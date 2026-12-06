import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSessionControl } from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  controlIntents,
  executions,
  receipts,
  sessions,
  turns,
  workerCredentials,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  reconcileExpiredLeases,
  reconcileOverdueInterrupts,
} from "./lease-reconcile.ts";
import { createPostgresTelemetryIngestStore } from "./telemetry-ingest-store.ts";

/**
 * Which hold gate each place asks, on the real store: fence.test.ts holds
 * the table's values, and a place that named another gate would pass it.
 * Each scene sets one column by hand and leaves the rest as they were:
 * whatever moves a generation, an auth revision or an execution on a bound
 * session moves its epoch too, and the epoch would answer first.
 */

const OWNER = testCaller(crypto.randomUUID());
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const LONG_AGO = new Date(Date.now() - 3_600_000);

type AttemptColumns = Partial<typeof attempts.$inferInsert>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

async function attemptOf(attemptId: string) {
  const [row] = await db
    .select()
    .from(attempts)
    .where(eq(attempts.id, attemptId));
  if (!row) throw new Error("attempt vanished");
  return row;
}

async function sessionOf(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

const setAttempt = (attemptId: string, columns: AttemptColumns) =>
  db.update(attempts).set(columns).where(eq(attempts.id, attemptId));

/** One of the attempt's own counters moved off its session's, by hand. */
async function moveCounter(
  attemptId: string,
  column: "executionGeneration" | "authRevision",
) {
  const attempt = await attemptOf(attemptId);
  await setAttempt(attemptId, { [column]: attempt[column] + 1 });
}

const leaseRanOut = (attemptId: string) =>
  setAttempt(attemptId, { leaseExpiresAt: new Date(Date.now() - 1_000) });

/** The session named another execution, by hand, on the epoch it had. */
const bindElsewhere = (sessionId: string) =>
  db
    .update(sessions)
    .set({ executionId: `exec-${crypto.randomUUID()}` })
    .where(eq(sessions.id, sessionId));

async function desiredStateOf(executionId: string) {
  const [row] = await db
    .select({ desiredState: executions.desiredState })
    .from(executions)
    .where(eq(executions.id, executionId));
  return row?.desiredState;
}

describe("a claim asked for again", () => {
  /** A claim answered once, and how its worker asks for it again. */
  async function claimedOnce() {
    const { sessionId } = await newPartitionedSession(db, "replay");
    const launch = await launchSession(db, { sessionId });
    const again = () =>
      gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
        },
      );
    const first = await again();
    return { attemptId: first.attempt_id, again };
  }

  // The replay is given a whole lease, so the one that ran out is not read.
  test("is answered with the same attempt, its lease run out or not", async () => {
    const { attemptId, again } = await claimedOnce();
    await leaseRanOut(attemptId);
    expect((await again()).attempt_id).toBe(attemptId);
  });

  test.each(["executionGeneration", "authRevision"] as const)(
    "is refused once the attempt's %s is not its session's",
    async (column) => {
      const { attemptId, again } = await claimedOnce();
      await moveCounter(attemptId, column);
      await expect(again()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    },
  );
});

describe("the attempt a telemetry credential speaks for", () => {
  async function held(attemptId: string) {
    const [credential] = await db
      .select({ tokenHash: workerCredentials.tokenHash })
      .from(workerCredentials)
      .where(
        and(
          eq(workerCredentials.attemptId, attemptId),
          eq(workerCredentials.purpose, "gateway"),
        ),
      );
    if (!credential) throw new Error("no gateway credential");
    const record = await createPostgresTelemetryIngestStore(
      db,
    ).attemptOfCredential(credential.tokenHash);
    return record?.held;
  }

  test("holds its session while the claim stands", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    expect(await held(worker.scope.attempt_id)).toBe(true);
  });

  test.each(["executionGeneration", "authRevision"] as const)(
    "no longer holds it once its %s is not its session's",
    async (column) => {
      const worker = await claimedSession(db, gateway, OWNER);
      await moveCounter(worker.scope.attempt_id, column);
      expect(await held(worker.scope.attempt_id)).toBe(false);
    },
  );
});

describe("the lease sweep", () => {
  test("fences the session of an attempt whose lease ran out: its epoch moves and its execution is asked to go", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    const before = await sessionOf(worker.sessionId);
    await leaseRanOut(worker.scope.attempt_id);

    const swept = await reconcileExpiredLeases(db, {});

    expect(swept.map((row) => row.action)).toEqual(["fenced"]);
    expect((await sessionOf(worker.sessionId)).leaseEpoch).toBe(
      before.leaseEpoch + 1,
    );
    expect(await desiredStateOf(worker.executionId)).toBe("terminated");
  });

  test("only ends an attempt whose session names another execution: the session's epoch stays and nothing is asked to go", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    const before = await sessionOf(worker.sessionId);
    await leaseRanOut(worker.scope.attempt_id);
    await bindElsewhere(worker.sessionId);

    const swept = await reconcileExpiredLeases(db, {});

    expect(swept.map((row) => row.action)).toEqual(["ended"]);
    expect((await sessionOf(worker.sessionId)).leaseEpoch).toBe(
      before.leaseEpoch,
    );
    expect(await desiredStateOf(worker.executionId)).toBe("running");
    expect((await attemptOf(worker.scope.attempt_id)).state).toBe("lost");
  });
});

describe("the sweep of interrupts nobody settled", () => {
  /** A running turn a person asked to stop long ago, still open. */
  async function interruptedLongAgo() {
    const worker = await claimedSession(db, gateway, OWNER);
    const next = await gateway.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    const [turn] = await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId));
    if (!turn) throw new Error("no turn");
    const receiptId = crypto.randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: OWNER.ownerId,
      operation: "interrupt",
      targetRef: { session_id: worker.sessionId },
      createdAt: LONG_AGO,
    });
    await db.insert(controlIntents).values({
      id: crypto.randomUUID(),
      sessionId: worker.sessionId,
      kind: "interrupt",
      targetTurnId: turn.id,
      attemptId: worker.scope.attempt_id,
      receiptId,
      issuedAt: LONG_AGO,
    });
    return worker;
  }

  const sweep = () => reconcileOverdueInterrupts(db, { deadlineMs: 60_000 });

  test("asks the execution of the attempt that still runs the turn to go", async () => {
    const worker = await interruptedLongAgo();
    expect((await sweep()).map((row) => row.attemptId)).toEqual([
      worker.scope.attempt_id,
    ]);
    expect(await desiredStateOf(worker.executionId)).toBe("terminated");
  });

  test("leaves an attempt whose session names another execution alone", async () => {
    const worker = await interruptedLongAgo();
    const before = await sessionOf(worker.sessionId);
    await bindElsewhere(worker.sessionId);

    expect(await sweep()).toEqual([]);
    expect((await sessionOf(worker.sessionId)).leaseEpoch).toBe(
      before.leaseEpoch,
    );
    expect(await desiredStateOf(worker.executionId)).toBe("running");
  });

  // The pick leaves such an attempt out too, before the batch's limit: one
  // judged only under the lock would take the place of one still owed a kill.
  test("gives an attempt whose session names another execution no place in the batch", async () => {
    const workers = [await interruptedLongAgo(), await interruptedLongAgo()];
    const [first] = await db
      .select({ id: attempts.id })
      .from(attempts)
      .orderBy(asc(attempts.id))
      .limit(1);
    const moved = workers.find((each) => each.scope.attempt_id === first?.id);
    const owed = workers.find((each) => each.scope.attempt_id !== first?.id);
    if (!moved || !owed) throw new Error("two attempts expected");
    await bindElsewhere(moved.sessionId);

    const swept = await reconcileOverdueInterrupts(db, {
      deadlineMs: 60_000,
      limit: 1,
    });

    expect(swept.map((row) => row.attemptId)).toEqual([owed.scope.attempt_id]);
  });
});

describe("a pause of a session a worker is bound to", () => {
  const pause = async (sessionId: string) =>
    createPostgresSessionControl(db).pauseAtomic({
      principal: OWNER,
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: (await sessionOf(sessionId)).revision,
      reason: "by hand",
      now: new Date(),
    });

  // A silent worker is not a worker seen gone: the lease sweep and the
  // exit's confirmation finish the pause, so no lease is read here.
  test("waits on its worker to drain, the worker's lease run out or not: no stop is written and the epoch stays", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    const before = await sessionOf(worker.sessionId);
    await leaseRanOut(worker.scope.attempt_id);

    expect((await pause(worker.sessionId)).outcome).toBe("accepted");

    const after = await sessionOf(worker.sessionId);
    expect(after.admissionState).toBe("pausing");
    expect(after.leaseEpoch).toBe(before.leaseEpoch);
    expect(await desiredStateOf(worker.executionId)).toBe("running");
  });

  test("has no worker to wait on once the attempt ended: with no checkpoint to stand on, it is refused", async () => {
    const worker = await claimedSession(db, gateway, OWNER);
    await setAttempt(worker.scope.attempt_id, {
      state: "lost",
      endedAt: new Date(),
    });

    expect((await pause(worker.sessionId)).outcome).toBe(
      "checkpoint_unavailable",
    );
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("active");
  });
});
