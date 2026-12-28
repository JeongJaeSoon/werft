import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { webSessionIdSchema } from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  egressClientAddressOf,
  WORKER_LEASE_LOST_END_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "./db-clock.ts";
import {
  createPostgresEgressForwardBinding,
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  installationConfig,
  sessions,
  turns,
  unassignedSessions,
  workerCredentials,
  workerLaunches,
} from "./schema.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./sessions/cut-turn-retry-since.ts";
import {
  endedTurnMark,
  idleWorkerCondition,
  unfinishedTurnMark,
} from "./sessions/index.ts";
import { settleStaleStatuses } from "./sessions/session-events.ts";
import { expression } from "./sessions/session-fragments.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession, claimLaunch, sendInput } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

/**
 * After a person denies a call, only what a person sends takes the session on:
 * whatever else waits in its queue, or comes, stays there, whatever becomes of
 * the worker, and goes to the agent with their next words.
 */

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  // A cut-off turn may run again by itself.
  const value = sql`to_jsonb(clock_timestamp() - interval '1 minute')`;
  await db
    .insert(installationConfig)
    .values({ key: CUT_TURN_RETRY_SINCE_KEY, value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no admin");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

const BINDS = { egress_start_bind: true } as const;

async function bind(attemptId: string) {
  const [credential] = await db
    .select({ tokenHash: workerCredentials.tokenHash })
    .from(workerCredentials)
    .where(
      and(
        eq(workerCredentials.attemptId, attemptId),
        eq(workerCredentials.purpose, "egress_report"),
      ),
    );
  const address = egressClientAddressOf("10.0.3.2");
  if (!credential || !address) throw new Error("no credential to bind");
  await createPostgresEgressForwardBinding(db).start({
    tokenHash: credential.tokenHash,
    client: address,
  });
}

type Worker = Pick<
  Awaited<ReturnType<typeof claimedSession>>,
  "principal" | "scope" | "executionId" | "sessionId"
>;
type Running = Worker & { turnId: string };

const handed = async (worker: Worker) =>
  (await gateway.nextInput(worker.principal, worker.scope)).input ?? null;

async function running(): Promise<Running> {
  const worker = await claimedSession(db, gateway, owner, {
    capabilities: BINDS,
  });
  await bind(worker.scope.attempt_id);
  const input = await handed(worker);
  if (!input) throw new Error("no input delivered");
  return { ...worker, turnId: input.turn_id };
}

async function asks(worker: Running) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command: "rm -rf build" },
    },
  });
  return requestId;
}

const denies = (worker: Running, requestId: string) =>
  createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).answer(owner, worker.sessionId, {
    idempotencyKey: randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "deny" },
  });

async function ends(worker: Running) {
  const revision = Number(worker.turnId) - 1;
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    finalize_key: `${worker.scope.attempt_id}:${worker.turnId}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: "interrupted",
      result: null,
      usage: null,
    },
    checkpoint: {
      revision,
      manifest_ref: `manifests/${revision}.json`,
      manifest_sha256: "c".repeat(64),
    },
  });
}

/** What a waiting poll asks between its reads: whether to read again. */
const pending = ({ scope }: Worker) =>
  createPostgresWorkerUnitOfWork(db).nextInputPending({
    fence: {
      sessionId: scope.session_id,
      attemptId: scope.attempt_id,
      leaseEpoch: scope.lease_epoch,
      executionGeneration: scope.execution_generation,
      authRevision: scope.auth_revision,
    },
    budget: { costUsd: 1_000, tokens: null },
  });

/** As a wait, a bot or a notice sends one: signed in as no one. */
const noOneSends = (sessionId: string, message: string) => {
  const { webSessionId: _, ...actor } = owner.actor ?? { userId: "" };
  return sendInput(db, { ...owner, actor } as Caller, sessionId, message);
};

const turnsOf = (sessionId: string) =>
  db
    .select({ message: turns.message, status: turns.status })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

const waiting = async (sessionId: string) =>
  (await turnsOf(sessionId))
    .filter((turn) => turn.status === "queued")
    .map((turn) => turn.message);

async function standing(sessionId: string) {
  const [row] = await db
    .select({
      admission: sessions.admissionState,
      status: sessions.status,
      listed: unassignedSessions.sessionId,
    })
    .from(sessions)
    .leftJoin(unassignedSessions, eq(unassignedSessions.sessionId, sessions.id))
    .where(eq(sessions.id, sessionId));
  return { ...row, listed: row?.listed != null };
}
const AT_REST = {
  admission: "active",
  status: "idle",
  listed: false,
} as const;

/** What each of the queued turns is handed out as, one after another. */
async function runsAll(worker: Worker) {
  const messages: string[] = [];
  for (;;) {
    const input = await handed(worker);
    if (input === null) return messages;
    messages.push(input.message);
    await ends({ ...worker, turnId: input.turn_id });
  }
}

const HELD =
  "This input came while your work was stopped by a person's refusal";

test("what no person sent is not handed out after a denial, whenever it came, and asks for no worker", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await denies(worker, requestId);
  await ends(worker);
  expect(await handed(worker)).toBeNull();
  await noOneSends(worker.sessionId, "look at it again");
  expect(await handed(worker)).toBeNull();
  expect(await waiting(worker.sessionId)).toEqual([
    "checks finished",
    "look at it again",
  ]);
  expect(await standing(worker.sessionId)).toEqual(AT_REST);
  expect(await pending(worker)).toBe(false);
  // Its worker may go to another's work, and its thread reads as stopped.
  const id = expression(sql`${sessions.id}`);
  const read = await db
    .select({
      idle: sql<boolean>`${idleWorkerCondition()}`,
      coming: sql<string | null>`${unfinishedTurnMark(id)}`,
      last: sql<string | null>`${endedTurnMark(id)}`,
    })
    .from(sessions)
    .innerJoin(
      workerLaunches,
      eq(workerLaunches.executionId, sessions.executionId),
    )
    .where(eq(sessions.id, worker.sessionId));
  expect(read).toEqual([{ idle: true, coming: null, last: "idle:1:cut" }]);
  // Nor does the sweep of statuses that say something else take it up.
  const stale = await settleStaleStatuses(db, {
    limit: 100,
    dryRun: true,
    onError: () => {},
  });
  expect(stale).not.toContain(worker.sessionId);
});

test("a person's next words take it on, and what waited goes to the agent before them, to be left until read", async () => {
  const worker = await running();
  await denies(worker, await asks(worker));
  await ends(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await noOneSends(worker.sessionId, "look at it again");
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  expect(await pending(worker)).toBe(true);

  const [checks, look, words, ...rest] = await runsAll(worker);
  expect(checks).toContain(HELD);
  expect(checks).toContain("A person refused these calls of yours");
  expect(checks).toEndWith("checks finished");
  expect(look).toContain(HELD);
  expect(look).toEndWith("look at it again");
  expect(words).not.toContain(HELD);
  expect(words).toEndWith("do the docs instead");
  expect(rest).toEqual([]);

  // The rest is over: what comes now starts a turn as before.
  await noOneSends(worker.sessionId, "checks finished again");
  const after = await handed(worker);
  expect(after?.message).toEndWith("checks finished again");
  expect(after?.message).not.toContain(HELD);
});

test("what a person sent before the denial takes it on at once, with what else waited", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  await denies(worker, requestId);
  await ends(worker);
  const [checks, words] = await runsAll(worker);
  expect(checks).toEndWith("checks finished");
  expect(words).toEndWith("and then the docs");
});

describe("the worker goes after the denial", () => {
  const goes = {
    "once it ended the turn": async (worker: Running) => {
      await ends(worker);
      await confirmExecutionGone(db, worker.executionId);
    },
    "with no word": (worker: Running) =>
      confirmExecutionGone(db, worker.executionId),
    "having lost its lease": async (worker: Running) => {
      await db
        .update(attempts)
        .set({ leaseExpiresAt: fromDbNow(-1_000) })
        .where(eq(attempts.id, worker.scope.attempt_id));
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: worker.executionId,
        now: new Date(),
        endReason: WORKER_LEASE_LOST_END_REASON,
      });
    },
  };

  test.each(Object.keys(goes) as (keyof typeof goes)[])(
    "%s: the turn does not run again by itself, what waited is kept, and a person's words bring both a worker",
    async (how) => {
      const worker = await running();
      const requestId = await asks(worker);
      await noOneSends(worker.sessionId, "checks finished");
      await denies(worker, requestId);
      await goes[how](worker);
      expect(await waiting(worker.sessionId)).toEqual(["checks finished"]);
      expect(await standing(worker.sessionId)).toEqual(AT_REST);
      await noOneSends(worker.sessionId, "look at it again");
      expect(await standing(worker.sessionId)).toEqual(AT_REST);

      await sendInput(db, owner, worker.sessionId, "do the docs instead");
      expect(await standing(worker.sessionId)).toEqual({
        admission: "active",
        status: "queued",
        listed: true,
      });
      const { worker: next } = await claimLaunch(db, gateway, worker.sessionId);
      const input = await handed({ ...next, sessionId: worker.sessionId });
      expect(input?.message).toEndWith("checks finished");
    },
  );

  test.each(["with no word", "having lost its lease"] as const)(
    "%s, with nothing behind it: a denied turn does not run again, one nobody denied does",
    async (how) => {
      const denied = await running();
      await denies(denied, await asks(denied));
      await goes[how](denied);
      expect(await waiting(denied.sessionId)).toEqual([]);

      const cut = await running();
      await asks(cut);
      await goes[how](cut);
      expect(await waiting(cut.sessionId)).toHaveLength(1);
    },
  );
});

test("a session stopped at rest and resumed is still at rest", async () => {
  const worker = await running();
  await denies(worker, await asks(worker));
  await ends(worker);
  await noOneSends(worker.sessionId, "checks finished");
  await confirmExecutionGone(db, worker.executionId);
  const [stopped] = await db
    .update(sessions)
    .set({ admissionState: "stopped", status: "stopped" })
    .where(eq(sessions.id, worker.sessionId))
    .returning({ revision: sessions.revision });
  const resumed = await createPostgresSessionControl(db).resumeAtomic({
    principal: owner,
    sessionId: worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: "resume",
    expectedRevision: stopped?.revision ?? -1,
    now: new Date(),
  });
  expect(resumed.outcome).toBe("accepted");
  expect(await waiting(worker.sessionId)).toEqual(["checks finished"]);
  expect(await standing(worker.sessionId)).toEqual(AT_REST);
});

describe("a routine's run", () => {
  const BY_ROUTINE = {
    requesterKind: "routine",
    requesterId: randomUUID(),
    requesterAuth: { method: "routine" },
    sentByPerson: false,
  };
  const asRoutine = (sessionId: string, message: string) =>
    db
      .update(turns)
      .set(BY_ROUTINE)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.message, message)));

  test("goes on from what it waited for though a call of it was denied", async () => {
    const worker = await running();
    await db
      .update(turns)
      .set(BY_ROUTINE)
      .where(eq(turns.sessionId, worker.sessionId));
    const requestId = await asks(worker);
    await noOneSends(worker.sessionId, "checks finished");
    await denies(worker, requestId);
    await ends(worker);
    expect(await standing(worker.sessionId)).toMatchObject({
      status: "queued",
    });
  });

  test("is not held by a denial before it", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await noOneSends(worker.sessionId, "the weekly report");
    await asRoutine(worker.sessionId, "the weekly report");
    await denies(worker, requestId);
    await ends(worker);
    expect(await standing(worker.sessionId)).toMatchObject({
      status: "queued",
    });
  });
});
