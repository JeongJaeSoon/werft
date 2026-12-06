import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { RegisterPendingRequest } from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
  expireParkedGroups,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  pendingRequests,
  queueMessages,
  sessions,
  turnContinuations,
  turns,
} from "./schema.ts";
import { lineEntries } from "./sessions/line-facts.ts";
import { createPostgresWorkerPendingStore } from "./sessions/pending-control.ts";
import { parkDueRequests } from "./sessions/timed-park.ts";
import { rowsOf } from "./statement-rows.ts";
import { testWorkerGateway, workerOf } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * Input sent to a session the platform parked to wait for a person's
 * answer: taken and kept queued, and run after the turn that carries the
 * answer on.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000002d");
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
const PASS = { limit: 100, dryRun: false, enabled: true };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

function gateway() {
  return testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      pendingTtlMs: 1_800_000,
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
}

/** A running turn that asked a person, its request due to park. */
async function asking() {
  const worker = await claimedSession(db, gateway(), OWNER);
  const next = await gateway().nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope = { ...worker.scope, turn_id: next.input.turn_id };
  const requestId = `req_${crypto.randomUUID()}`;
  const body: RegisterPendingRequest = {
    ...scope,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
    announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "c".repeat(64),
      answers_through: 0,
    },
    timed_park: true,
  };
  await gateway().registerPending(worker.principal, body);
  await db
    .update(pendingRequests)
    .set({ parkAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.requestId, requestId));
  return { ...worker, scope, requestId };
}

/** The park opened and still draining: the worker has not cut its turn. */
async function parking() {
  const turn = await asking();
  await parkDueRequests(db, PASS);
  return turn;
}

/** The park settled: the worker gone, the session paused for the answer. */
async function parked() {
  const turn = await parking();
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: turn.executionId,
    now: new Date(),
  });
  return turn;
}

function send(sessionId: string, message: string) {
  return createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    sessionId,
    message,
  });
}

function allow(sessionId: string, requestId: string) {
  return createPendingRequestService({
    authorization: createAuthorizationPolicy(),
    store: createPostgresPendingRequests(db),
  }).answer(OWNER, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
}

async function admission(sessionId: string) {
  const [found] = await db
    .select({
      admission: sessions.admissionState,
      pauseReason: sessions.pauseReason,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return found;
}

/** The session's turns in the order they run, the carrying turn marked. */
async function line(sessionId: string) {
  const rows = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      message: turns.message,
      carries: turnContinuations.parkedTurnId,
    })
    .from(turns)
    .leftJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map((row) => [
    row.sequence,
    row.status,
    row.carries === null ? row.message : "carries the answer",
  ]);
}

/** The turn of each queue row of the session, oldest first: a worker's order. */
async function queueRows(sessionId: string) {
  const rows = await db
    .select({ sequence: turns.sequence })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .where(eq(queueMessages.sessionId, sessionId))
    .orderBy(asc(queueMessages.id));
  return rows.map((row) => row.sequence);
}

/** The worker a resume launches, restored, and what it is handed in turn. */
async function resumed(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway().bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const worker = workerOf(claimed, launch.executionId);
  if (claimed.restore !== null) {
    await gateway().ready(worker.principal, {
      ...worker.scope,
      restored_revision: claimed.restore.revision,
    });
  }
  const runNext = async () => {
    const next = await gateway().nextInput(worker.principal, worker.scope);
    if (!next.input) return null;
    await gateway().finalize(worker.principal, {
      ...worker.scope,
      turn_id: next.input.turn_id,
      finalize_key: `${worker.scope.attempt_id}:${next.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    return next.input.turn_id;
  };
  return { runNext };
}

describe("input sent to a session a park holds for a person's answer", () => {
  test("is taken, not refused SESSION_PAUSED: its turn waits queued, past the place left for the turn that carries the answer, and the session stays paused", async () => {
    const turn = await parked();

    const first = await send(turn.sessionId, "and one more thing");
    const second = await send(turn.sessionId, "and another");

    expect(first).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "3", receipt_status: "accepted" },
    });
    expect(second).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "4" },
    });
    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [3, "queued", "and one more thing"],
      [4, "queued", "and another"],
    ]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
  });

  test("the answer's turn runs first and the held input after it, each once, on the worker the answer resumes", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await send(turn.sessionId, "and another");

    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "and one more thing"],
      [4, "queued", "and another"],
    ]);
    // One queue row a turn, in sequence order: none written twice or left out.
    expect(await queueRows(turn.sessionId)).toEqual([2, 3, 4]);
    expect((await admission(turn.sessionId))?.admission).toBe("resuming");
    const worker = await resumed(turn.sessionId);
    expect([
      await worker.runNext(),
      await worker.runNext(),
      await worker.runNext(),
      await worker.runNext(),
    ]).toEqual(["2", "3", "4", null]);
  });

  test("the resumed session stands in line from when the held input came, not from when the answer did", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await send(turn.sessionId, "and another");
    const came = new Date(Date.now() - 600_000);
    await db
      .update(turns)
      .set({ queueSince: came })
      .where(and(eq(turns.sessionId, turn.sessionId), eq(turns.sequence, 3)));

    await allow(turn.sessionId, turn.requestId);

    const entries = rowsOf<{ line_since: Date | string }>(
      await db.execute(lineEntries(sql`${sessions.id} = ${turn.sessionId}`)),
    );
    expect(entries.map((entry) => new Date(entry.line_since))).toEqual([came]);
  });

  test("a park nobody answered carries on with the denial first, then the held input", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    // Only while timed parks are on does a lapse carry the turn on.
    await db
      .insert(schema.installationConfig)
      .values({ key: "timed_park_enabled", value: true });
    await db
      .update(pendingRequests)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(pendingRequests.requestId, turn.requestId));

    await expireParkedGroups(db, { limit: 100, dryRun: false });

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "and one more thing"],
    ]);
    expect(await queueRows(turn.sessionId)).toEqual([2, 3]);
    const worker = await resumed(turn.sessionId);
    expect([await worker.runNext(), await worker.runNext()]).toEqual([
      "2",
      "3",
    ]);
  });

  test("input queued before the park still runs before the turn that carries the answer, and input the park held after it", async () => {
    const turn = await asking();
    await send(turn.sessionId, "said while the turn ran");
    await parkDueRequests(db, PASS);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    await send(turn.sessionId, "said while it was parked");

    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "said while the turn ran"],
      [3, "queued", "carries the answer"],
      [4, "queued", "said while it was parked"],
    ]);
    expect(await queueRows(turn.sessionId)).toEqual([2, 3, 4]);
  });

  test("a park still draining takes it too, and leaves one place for the turn it will park", async () => {
    const turn = await parking();
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "awaiting_input",
    });

    expect(await send(turn.sessionId, "and one more thing")).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "3" },
    });
  });

  test("a pause a person asked for, one they took over from the park, and an emergency stop still refuse it", async () => {
    for (const pauseReason of [null, "emergency_stopped"] as const) {
      const turn = await parked();
      await db
        .update(sessions)
        .set({ pauseReason })
        .where(eq(sessions.id, turn.sessionId));

      expect(await send(turn.sessionId, "and one more thing")).toEqual({
        outcome: "rejected",
        admissionState: "paused",
      });
      expect(await line(turn.sessionId)).toEqual([
        [1, "interrupted", "first input"],
      ]);
    }
  });
});

describe("a drain park, whose session stays active", () => {
  test("keeps its order: input sent meanwhile takes the next place and runs before the turn that carries the answer", async () => {
    const turn = await asking();
    await gateway().finalize(turn.principal, {
      ...turn.scope,
      finalize_key: `${turn.scope.attempt_id}:${turn.scope.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "interrupted",
        reason: "input_wait_parked",
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `sessions/${turn.sessionId}/checkpoints/0000000000/${turn.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
        manifest_sha256: "d".repeat(64),
      },
    });
    expect((await admission(turn.sessionId))?.admission).toBe("active");

    await send(turn.sessionId, "said after the drain park");
    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "said after the drain park"],
      [3, "queued", "carries the answer"],
    ]);
  });
});
