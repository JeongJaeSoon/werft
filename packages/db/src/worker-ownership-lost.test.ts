import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  WORKER_LEASE_LOST_END_REASON,
  WORKER_OWNERSHIP_LOST_REASON,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq, ne, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { fromDbNow } from "./db-clock.ts";
import {
  createPostgresPendingRequests,
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  events,
  executions,
  installationConfig,
  pendingRequests,
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "./schema.ts";
import { contextGapAttention } from "./sessions/context-gap.ts";
import {
  CUT_OFF_INPUT_LINE,
  NEW_WORKER_LINE,
} from "./sessions/cut-off-input.ts";
import { CUT_TURN_RETRY_SINCE_KEY } from "./sessions/cut-turn-retry-since.ts";
import { revokeExecutionAtomic } from "./sessions/execution-revocation.ts";
import { reconcileExpiredLeases } from "./sessions/lease-reconcile.ts";
import { SLACK_WAKE_CHANNEL } from "./slack-wake.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A turn whose worker went away. The turn fails with `worker_ownership_lost`
 * and the session stays when both halves are there: the scheduler saw the
 * worker exit as one that gave its lease up, and that lease has run out.
 * With either half missing the turn fails as `worker_gone` and the session
 * stays just the same, unless a person asked for the stop the exit ends:
 * then the turn is `outcome_unknown` and an operator decides, as before.
 */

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
const LIMITS = { storageLimitBytes: 1e15 };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;
let woken: string[];
let owner: Caller;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  gateway = testWorkerGateway(db, CATALOG);
  woken = [];
  await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
    woken.push(payload);
  });
});

/** What the Slack role's channel carried since the last ask. */
async function slackWokenSince() {
  // PGlite hands notices over after the statement that committed them.
  await client.query("SELECT 1");
  return woken.splice(0);
}

afterEach(async () => {
  await client.close();
});

/**
 * A session whose first turn a claimed worker is running, and which has
 * reached outside (an accepted call_mcp receipt): what it did may not be
 * done twice, so a cut-off one is never run again by itself and these
 * tests read the exit as it is for a person to go on from.
 * cut-turn-retry.test.ts has the turns that left no trace.
 */
async function runningTurn({ trace = true } = {}) {
  const worker = await claimedSession(db, gateway, owner);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  if (trace) await reachedOutside(worker.sessionId, next.input.turn_id);
  return { ...worker, attemptId: worker.scope.attempt_id };
}

/** A tool call of the running turn that went out, recorded before it did. */
async function reachedOutside(sessionId: string, turnId: string) {
  await db.insert(receipts).values({
    id: crypto.randomUUID(),
    ownerId: owner.ownerId,
    operation: "call_mcp",
    status: "accepted",
    targetRef: { session_id: sessionId, turn_id: turnId },
  });
}

/** Moves the lease's end on the database clock, which judges it. */
async function leaseEndsIn(attemptId: string, ms: number) {
  await db
    .update(attempts)
    .set({ leaseExpiresAt: fromDbNow(ms) })
    .where(eq(attempts.id, attemptId));
}

/** The scheduler's look at an execution it saw gone. */
function seenGone(executionId: string, endReason?: string) {
  return createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId,
    now: new Date(),
    ...(endReason === undefined ? {} : { endReason }),
  });
}

async function revisionOf(sessionId: string) {
  const [row] = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row.revision;
}

/** A person's terminate of the session, accepted and waiting on the exit. */
async function terminateAsked(sessionId: string) {
  const asked = await createPostgresSessionControl(db).terminateAtomic({
    principal: owner,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: "terminate",
    expectedRevision: await revisionOf(sessionId),
    reason: "operator",
    now: new Date(),
  });
  expect(asked.outcome).toBe("accepted");
}

async function append(sessionId: string, message: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: owner,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
}

async function stateOf(sessionId: string) {
  const [session] = await db
    .select({
      admission: sessions.admissionState,
      status: sessions.status,
      executionId: sessions.executionId,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  const turnRows = await db
    .select({
      status: turns.status,
      reason: turns.terminalReason,
      unknown: turns.outcomeUnknown,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  const [attempt] = await db
    .select({ state: attempts.state, endReason: attempts.endReason })
    .from(attempts)
    .where(eq(attempts.sessionId, sessionId));
  const [launch] = await db
    .select({ slotReleasedAt: workerLaunches.slotReleasedAt })
    .from(workerLaunches)
    .where(eq(workerLaunches.sessionId, sessionId));
  const receiptRows = await db
    .select({ status: receipts.status, error: receipts.error })
    .from(receipts)
    .where(ne(receipts.operation, "call_mcp"));
  const queued = await db
    .select({ turnId: queueMessages.turnId })
    .from(queueMessages)
    .where(eq(queueMessages.sessionId, sessionId));
  const signals = await db
    .select({ sessionId: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
  return {
    session: {
      admission: session?.admission,
      status: session?.status,
      bound: session?.executionId != null,
    },
    turns: turnRows,
    attempt,
    slotReleased: launch?.slotReleasedAt != null,
    receipts: receiptRows.map((row) => ({
      status: row.status,
      code: (row.error as { code?: string } | null)?.code ?? null,
    })),
    queueRows: queued.length,
    signalled: signals.length > 0,
  };
}

async function statusEvents(sessionId: string) {
  const rows = await db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(eq(events.sessionId, sessionId))
    .orderBy(asc(events.id));
  return rows
    .filter((row) => row.type === "status")
    .map((row) => row.payload as Record<string, unknown>);
}

const LOST_TURN = {
  status: "failed",
  reason: WORKER_OWNERSHIP_LOST_REASON,
  unknown: false,
};
const GONE_TURN = {
  status: "failed",
  reason: "worker_gone",
  unknown: false,
};
const UNKNOWN_TURN = {
  status: "outcome_unknown",
  reason: "execution_gone",
  unknown: true,
};
const RELEASED = { sessionReleased: true, slotReleased: true };
const KEPT = { admission: "active", status: "idle", bound: false } as const;
const HELD = {
  admission: "recovery_required",
  status: "failed",
  bound: false,
} as const;

describe("a running turn whose execution is seen gone: the worker's word x its lease", () => {
  // Every combination of the two halves. Only the first is a lost lease; a
  // worker that went away with no word is gone, its lease run out or not.
  const TABLE = [
    {
      word: true,
      lease: "expired",
      result: RELEASED,
      turn: LOST_TURN,
      session: KEPT,
      receipt: { status: "failed", code: "WORKER_OWNERSHIP_LOST" },
      attempt: { state: "lost", endReason: WORKER_LEASE_LOST_END_REASON },
    },
    {
      word: false,
      lease: "expired",
      result: RELEASED,
      turn: GONE_TURN,
      session: KEPT,
      receipt: { status: "failed", code: "WORKER_OWNERSHIP_LOST" },
      attempt: { state: "lost", endReason: "execution_gone" },
    },
    {
      word: false,
      lease: "live",
      result: RELEASED,
      turn: GONE_TURN,
      session: KEPT,
      receipt: { status: "failed", code: "WORKER_OWNERSHIP_LOST" },
      attempt: { state: "lost", endReason: "execution_gone" },
    },
  ] as const;

  for (const row of TABLE) {
    test(`word ${row.word ? "kept" : "absent"}, lease ${row.lease}: turn ${row.turn.status} (${row.turn.reason}), session ${row.session.admission}`, async () => {
      const worker = await runningTurn();
      await leaseEndsIn(
        worker.attemptId,
        row.lease === "expired" ? -1_000 : 60_000,
      );
      await slackWokenSince();

      expect(
        await seenGone(
          worker.executionId,
          row.word ? WORKER_LEASE_LOST_END_REASON : undefined,
        ),
      ).toEqual(row.result);
      // Its thread's failure line is the Slack role's to post.
      expect(await slackWokenSince()).toEqual(["turn_ended"]);

      const after = await stateOf(worker.sessionId);
      expect(after.turns).toEqual([row.turn]);
      expect(
        await db
          .select({ code: turns.errorCode })
          .from(turns)
          .where(eq(turns.sessionId, worker.sessionId)),
      ).toEqual([{ code: row.receipt.code }]);
      expect(after.session).toEqual(row.session);
      expect(after.receipts).toEqual([row.receipt]);
      expect(after.attempt).toEqual(row.attempt);
      expect(after.slotReleased).toBe(true);
      // A turn its worker's going away failed leaves the queue.
      expect(after.queueRows).toBe(0);
      // Nothing runs either turn again by itself.
      expect(after.signalled).toBe(false);
    });
  }

  test("word kept, lease live: nothing is settled, the word is recorded and the look is asked again", async () => {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, 60_000);
    const before = await stateOf(worker.sessionId);

    expect(
      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON),
    ).toEqual({
      leasePending: true,
      sessionReleased: false,
      slotReleased: false,
    });

    const after = await stateOf(worker.sessionId);
    expect(after.attempt?.endReason).toBe(WORKER_LEASE_LOST_END_REASON);
    // Still an open attempt: only the word was added.
    expect(after.attempt?.state).toBe(before.attempt?.state);
    expect({ ...after, attempt: before.attempt }).toEqual(before);
    expect(after.session.bound).toBe(true);
    expect(after.slotReleased).toBe(false);
    expect(after.turns[0]?.status).not.toBe("failed");
    expect(after.turns[0]?.status).not.toBe("outcome_unknown");
  });
});

describe("after the word is recorded", () => {
  async function waiting() {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, 60_000);
    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);
    return worker;
  }

  test("a later look that no longer sees the exit code still waits while the lease is live", async () => {
    const worker = await waiting();
    expect(await seenGone(worker.executionId)).toEqual({
      leasePending: true,
      sessionReleased: false,
      slotReleased: false,
    });
    expect((await stateOf(worker.sessionId)).session.bound).toBe(true);
  });

  test("the look after the lease runs out fails the turn and keeps the session, from the record alone", async () => {
    const worker = await waiting();
    await leaseEndsIn(worker.attemptId, -1_000);

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
    expect(after.attempt).toEqual({
      state: "lost",
      endReason: WORKER_LEASE_LOST_END_REASON,
    });
    expect(await statusEvents(worker.sessionId)).toContainEqual({
      phase: "idle",
      admission_state: "active",
      code: "WORKER_OWNERSHIP_LOST",
      terminal_reason: "worker_ownership_lost",
      message:
        "the worker lost its lease before the turn was finalized; the session goes on from its last checkpoint",
      failed_turn_count: 1,
    });
  });

  test("the lease sweep ends the attempt without overwriting the word, and the kill's look takes the new path", async () => {
    const worker = await waiting();
    await leaseEndsIn(worker.attemptId, -1_000);

    const swept = await reconcileExpiredLeases(db, {});
    expect(swept.map((lease) => lease.action)).toEqual(["fenced"]);
    expect((await stateOf(worker.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: WORKER_LEASE_LOST_END_REASON,
    });

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("a second look after the settle changes nothing and says nothing twice", async () => {
    const worker = await waiting();
    await leaseEndsIn(worker.attemptId, -1_000);
    await seenGone(worker.executionId);
    const settled = await stateOf(worker.sessionId);
    const said = await statusEvents(worker.sessionId);

    expect(await seenGone(worker.executionId)).toEqual({
      sessionReleased: false,
      slotReleased: false,
    });
    expect(await stateOf(worker.sessionId)).toEqual(settled);
    expect(await statusEvents(worker.sessionId)).toEqual(said);
  });
});

describe("a kill asked of the execution", () => {
  const killAsked = (executionId: string) =>
    db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, executionId));

  // The execution's kill alone says nothing of who asked: the lease sweep
  // writes it as a person's terminate does.
  test("is not held up by a live lease: the exit settles at once, the turn failed as gone", async () => {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, 60_000);
    await killAsked(worker.executionId);

    expect(
      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON),
    ).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([GONE_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("by the lease sweep still takes the new path when its look carries the worker's word", async () => {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, -1_000);
    // The sweep ran before any pass saw the exit: no word on the attempt.
    await reconcileExpiredLeases(db, {});
    expect((await stateOf(worker.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: "lease_expired",
    });

    expect(
      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON),
    ).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
  });
});

describe("the word kept before the exited resource is removed", () => {
  const store = () =>
    createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => {
        throw new Error("not used");
      },
    });
  const kept = (worker: { executionId: string }) =>
    store().recordLeaseGivenUp({
      executionId: worker.executionId,
      generation: 1,
    });

  test("is enough for a later look that never saw the exit code", async () => {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, 60_000);
    await kept(worker);
    expect((await stateOf(worker.sessionId)).attempt?.endReason).toBe(
      WORKER_LEASE_LOST_END_REASON,
    );

    // The pass died after the removal: the next one has only the record.
    expect(await seenGone(worker.executionId)).toEqual({
      leasePending: true,
      sessionReleased: false,
      slotReleased: false,
    });
    await leaseEndsIn(worker.attemptId, -1_000);
    expect(await seenGone(worker.executionId)).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("goes over the sweep's lease_expired, and over nothing else", async () => {
    const swept = await runningTurn();
    await leaseEndsIn(swept.attemptId, -1_000);
    await reconcileExpiredLeases(db, {});
    await kept(swept);
    expect((await stateOf(swept.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: WORKER_LEASE_LOST_END_REASON,
    });

    // An attempt that ended saying something else keeps what it said.
    const gone = await runningTurn();
    await seenGone(gone.executionId);
    await kept(gone);
    expect((await stateOf(gone.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: "execution_gone",
    });
  });
});

describe("a lease that ran out with no word from the worker", () => {
  // A node gone: the sweep asks for the kill, and no person did.
  test("the sweep records lease_expired and the turn fails as gone, the session kept", async () => {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, -1_000);

    await reconcileExpiredLeases(db, {});
    expect((await stateOf(worker.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: "lease_expired",
    });

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([GONE_TURN]);
    expect(after.session).toEqual(KEPT);
    expect(after.attempt).toEqual({
      state: "lost",
      endReason: "lease_expired",
    });
    expect(after.receipts).toEqual([
      { status: "failed", code: "WORKER_OWNERSHIP_LOST" },
    ]);
  });

  test("an attempt that already ended does not take the sweep's limit away from a live one", async () => {
    const ended = await runningTurn();
    await leaseEndsIn(ended.attemptId, -2_000);
    await reconcileExpiredLeases(db, {});
    expect((await stateOf(ended.sessionId)).attempt?.state).toBe("lost");

    const live = await runningTurn();
    await leaseEndsIn(live.attemptId, -1_000);

    const swept = await reconcileExpiredLeases(db, { limit: 1 });
    expect(swept.map((row) => row.attemptId)).toEqual([live.attemptId]);
    expect((await stateOf(live.sessionId)).attempt).toEqual({
      state: "lost",
      endReason: "lease_expired",
    });
  });
});

describe("a long lease given by an api that was leaving", () => {
  // What is left of a lease on the database clock, from the long lease's full
  // length down past its end: only the one that ran out is the sweep's.
  test("model check: the sweep ends an attempt exactly when its lease_expires_at has passed", async () => {
    const lefts = [75_000, 31_000, 1_000, -1_000];
    const turns = [];
    for (const left of lefts) {
      const worker = await runningTurn();
      await leaseEndsIn(worker.attemptId, left);
      turns.push({ left, worker });
    }

    const swept = await reconcileExpiredLeases(db, {});
    expect(swept.map((row) => row.attemptId).sort()).toEqual(
      turns
        .filter(({ left }) => left < 0)
        .map(({ worker }) => worker.attemptId)
        .sort(),
    );
    for (const { left, worker } of turns) {
      const { attempt } = await stateOf(worker.sessionId);
      if (left < 0) {
        expect(attempt).toEqual({ state: "lost", endReason: "lease_expired" });
      } else {
        expect(attempt?.state).toBe("running");
        expect(attempt?.endReason ?? null).toBeNull();
      }
    }
  });
});

describe("a worker that went away with no word, where no person asked for the stop", () => {
  const scheduler = () =>
    createPostgresSchedulerStore(db, {
      sessionBudget: { costUsd: 1_000, tokens: null },
      connectForLock: async () => {
        throw new Error("not used");
      },
    });

  test("the stream says the turn failed and the session stays, with the gone worker's own reason and words", async () => {
    const worker = await runningTurn();

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);

    expect(await statusEvents(worker.sessionId)).toContainEqual({
      phase: "idle",
      admission_state: "active",
      code: "WORKER_OWNERSHIP_LOST",
      terminal_reason: "worker_gone",
      message:
        "the worker went away before the turn was finalized; the session goes on from its last checkpoint",
      failed_turn_count: 1,
    });
    const [receipt] = await db
      .select({ status: receipts.status, error: receipts.error })
      .from(receipts)
      .where(ne(receipts.operation, "call_mcp"));
    expect(receipt).toEqual({
      status: "failed",
      error: {
        code: "WORKER_OWNERSHIP_LOST",
        message:
          "the worker went away before the turn was finalized; the session goes on from its last checkpoint",
      },
    });
  });

  test("a claimed launch asked to drain, taken down with its turn open, fails the turn as gone", async () => {
    const worker = await runningTurn();
    const asked = await scheduler().requestDrain(
      { executionId: worker.executionId, generation: 1 },
      60_000,
    );
    expect(asked?.busy).toBe(true);

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([GONE_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("a person's pause is not a stop of the turn: the turn fails as gone", async () => {
    const worker = await runningTurn();
    const paused = await createPostgresSessionControl(db).pauseAtomic({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "pause",
      expectedRevision: await revisionOf(worker.sessionId),
      reason: null,
      now: new Date(),
    });
    expect(paused.outcome).toBe("accepted");
    expect((await stateOf(worker.sessionId)).session.admission).toBe("pausing");

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([GONE_TURN]);
    // No checkpoint to pause on: the pause fails and the session is active.
    expect(after.session).toEqual(KEPT);
    expect(after.receipts).toContainEqual({
      status: "failed",
      code: "CHECKPOINT_UNAVAILABLE",
    });
  });

  test("an interrupt waiting on another session's turn is no stop of this one: the turn fails as gone", async () => {
    const worker = await runningTurn();
    const other = await runningTurn();
    const asked = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: owner,
      sessionId: other.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "interrupt",
      targetTurnId: "1",
    });
    expect(asked.outcome).toBe("accepted");

    expect(await seenGone(worker.executionId)).toEqual(RELEASED);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([GONE_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("an interrupt of an earlier turn, settled as that turn completed, is no stop of the next: the turn fails as gone", async () => {
    const worker = await runningTurn();
    await append(worker.sessionId, "second input");
    const asked = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "interrupt",
      targetTurnId: "1",
    });
    expect(asked.outcome).toBe("accepted");
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.attemptId}:1`,
      final_source_sequence: 0,
      // The turn was done before the interrupt took.
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input?.turn_id).toBe("2");
    await reachedOutside(worker.sessionId, "2");

    await seenGone(worker.executionId);

    expect((await stateOf(worker.sessionId)).turns).toEqual([
      { status: "completed", reason: null, unknown: false },
      GONE_TURN,
    ]);
  });

  // The stops a person asked for: nobody can say what the turn did, so each
  // leaves it unknown, as before.
  const ASKED = [
    {
      name: "a terminate under way",
      ask: (worker: { sessionId: string }) => terminateAsked(worker.sessionId),
      session: { admission: "closed", status: "stopped" },
    },
    {
      name: "an interrupt of the turn not yet settled",
      ask: async (worker: { sessionId: string }) => {
        const asked = await createPostgresTurnInterrupts(db).interruptAtomic({
          principal: owner,
          sessionId: worker.sessionId,
          idempotencyKey: crypto.randomUUID(),
          payloadHash: "interrupt",
          targetTurnId: "1",
        });
        expect(asked.outcome).toBe("accepted");
      },
      session: { admission: "recovery_required", status: "failed" },
    },
    {
      name: "the execution revoked",
      ask: async (worker: { sessionId: string }) => {
        await revokeExecutionAtomic(db, {
          sessionId: worker.sessionId,
          reason: "grant revoked",
          now: new Date(),
        });
      },
      session: { admission: "recovery_required", status: "stopped" },
    },
    {
      name: "a close draining",
      ask: async (worker: { sessionId: string }) => {
        const asked = await createPostgresSessionControl(db).closeAtomic({
          principal: owner,
          sessionId: worker.sessionId,
          idempotencyKey: crypto.randomUUID(),
          payloadHash: "close",
          expectedRevision: await revisionOf(worker.sessionId),
          reason: "work is done",
          now: new Date(),
        });
        expect(asked.outcome).toBe("accepted");
        expect((await stateOf(worker.sessionId)).session.admission).toBe(
          "closing",
        );
      },
      session: { admission: "closed", status: "stopped" },
    },
    {
      name: "a session already closed",
      ask: (worker: { sessionId: string }) =>
        db
          .update(sessions)
          .set({ admissionState: "closed", status: "stopped" })
          .where(eq(sessions.id, worker.sessionId)),
      session: { admission: "closed", status: "stopped" },
    },
  ] as const;

  for (const row of ASKED) {
    test(`${row.name}: the turn stays outcome_unknown, session ${row.session.admission}`, async () => {
      const worker = await runningTurn();
      await row.ask(worker);

      expect(await seenGone(worker.executionId)).toEqual(RELEASED);

      const after = await stateOf(worker.sessionId);
      expect(after.turns).toEqual([UNKNOWN_TURN]);
      expect(after.session).toEqual({ ...row.session, bound: false });
      // An unknown turn keeps the head of the queue for the decision.
      expect(after.queueRows).toBe(1);
      expect(after.receipts.map((receipt) => receipt.code)).not.toContain(
        "WORKER_OWNERSHIP_LOST",
      );
    });
  }

  test("a lease the worker gave up settles as lost even under an interrupt, and the interrupt's answer names that end", async () => {
    const worker = await runningTurn();
    const asked = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: owner,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: "interrupt",
      targetTurnId: "1",
    });
    if (asked.outcome !== "accepted") throw new Error(asked.outcome);
    await leaseEndsIn(worker.attemptId, -1_000);

    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    expect((await stateOf(worker.sessionId)).turns).toEqual([LOST_TURN]);
    // The turn failed before the interrupt took: it did nothing.
    const [receipt] = await db
      .select({ status: receipts.status, result: receipts.result })
      .from(receipts)
      .where(eq(receipts.id, asked.response.receipt_id));
    expect(receipt).toEqual({
      status: "succeeded",
      result: { turn_id: "1", terminal: "failed", no_op: true },
    });
  });
});

describe("going on from a lost turn", () => {
  const goOn = (sessionId: string, turnId: number) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      principal: { ...owner, requestId: crypto.randomUUID() },
      sessionId,
      // Whatever key comes with it: the store keys a continuation by its turn.
      idempotencyKey: crypto.randomUUID(),
      payloadHash: `continue:${turnId}`,
      message: "",
      continueTurn: turnId,
      limits: LIMITS,
    });

  async function lostTurn() {
    const worker = await runningTurn();
    await leaseEndsIn(worker.attemptId, -1_000);
    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);
    return worker;
  }

  test("asked twice, one queued turn with the lost turn's input is made, and the session is signalled", async () => {
    const worker = await lostTurn();

    const first = await goOn(worker.sessionId, 1);
    const second = await goOn(worker.sessionId, 1);

    expect(first.outcome).toBe("accepted");
    expect(second.outcome).toBe("replayed");
    expect(second).toMatchObject({
      response: (first as { response: unknown }).response,
    });
    const rows = await db
      .select({ sequence: turns.sequence, message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, worker.sessionId))
      .orderBy(asc(turns.sequence));
    expect(rows).toEqual([
      { sequence: 1, message: "first input" },
      { sequence: 2, message: "first input" },
    ]);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([
      LOST_TURN,
      { status: "queued", reason: null, unknown: false },
    ]);
    expect(after.signalled).toBe(true);
    expect(after.session.admission).toBe("active");
  });

  const send = (sessionId: string, idempotencyKey: string, message: string) =>
    createPostgresSessionUnitOfWork(db).appendInputAtomic({
      principal: owner,
      sessionId,
      idempotencyKey,
      payloadHash: message,
      message,
      limits: LIMITS,
    });
  const messagesOf = (sessionId: string) =>
    db
      .select({ sequence: turns.sequence, message: turns.message })
      .from(turns)
      .where(eq(turns.sessionId, sessionId))
      .orderBy(asc(turns.sequence));

  // A message after the lost turn goes on from it in its place, whether it
  // waited behind the turn or was sent since: no continuation is queued.
  test("a message that waited behind the lost turn takes the continuation's place", async () => {
    const worker = await runningTurn();
    expect((await send(worker.sessionId, "m-2", "second input")).outcome).toBe(
      "accepted",
    );
    await leaseEndsIn(worker.attemptId, -1_000);
    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    expect((await goOn(worker.sessionId, 1)).outcome).toBe("superseded");
    expect(await messagesOf(worker.sessionId)).toEqual([
      { sequence: 1, message: "first input" },
      { sequence: 2, message: "second input" },
    ]);
  });

  test("a message sent since takes its place too, and a continuation taken before it still answers the same", async () => {
    const lost = await lostTurn();
    expect((await send(lost.sessionId, "m-2", "second input")).outcome).toBe(
      "accepted",
    );
    expect((await goOn(lost.sessionId, 1)).outcome).toBe("superseded");

    const other = await lostTurn();
    const first = await goOn(other.sessionId, 1);
    expect(first.outcome).toBe("accepted");
    // A message under the key a continuation is named by is a message.
    expect(
      (await send(other.sessionId, "continue:1", "third input")).outcome,
    ).toBe("accepted");
    const again = await goOn(other.sessionId, 1);
    expect(again.outcome).toBe("replayed");
    expect(again).toMatchObject({
      response: (first as { response: unknown }).response,
    });
    expect(await messagesOf(other.sessionId)).toEqual([
      { sequence: 1, message: "first input" },
      { sequence: 2, message: "first input" },
      { sequence: 3, message: "third input" },
    ]);
  });

  test("a turn its worker's going away failed is gone on from the same way: one queued turn, then superseded", async () => {
    const worker = await runningTurn();
    await seenGone(worker.executionId);
    expect((await stateOf(worker.sessionId)).turns).toEqual([GONE_TURN]);

    const first = await goOn(worker.sessionId, 1);
    const second = await goOn(worker.sessionId, 1);
    expect([first.outcome, second.outcome]).toEqual(["accepted", "replayed"]);
    expect(await messagesOf(worker.sessionId)).toEqual([
      { sequence: 1, message: "first input" },
      { sequence: 2, message: "first input" },
    ]);
    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([
      GONE_TURN,
      { status: "queued", reason: null, unknown: false },
    ]);
    expect(after.session.admission).toBe("active");
    expect(after.signalled).toBe(true);

    // A message already behind another gone turn goes on from it instead.
    const other = await runningTurn();
    expect((await send(other.sessionId, "m-2", "second input")).outcome).toBe(
      "accepted",
    );
    await seenGone(other.executionId);
    expect((await goOn(other.sessionId, 1)).outcome).toBe("superseded");
    expect(await messagesOf(other.sessionId)).toEqual([
      { sequence: 1, message: "first input" },
      { sequence: 2, message: "second input" },
    ]);
  });

  test("a turn that did not end as a lost one has nothing to go on from", async () => {
    // Running: not a lost turn. Unknown (a person terminated it): the
    // session is closed and takes no input at all.
    const worker = await runningTurn();
    expect((await goOn(worker.sessionId, 1)).outcome).toBe("not_found");
    await terminateAsked(worker.sessionId);
    await seenGone(worker.executionId);
    expect((await stateOf(worker.sessionId)).turns).toEqual([UNKNOWN_TURN]);
    expect((await goOn(worker.sessionId, 1)).outcome).toBe("rejected");
    // Nor a turn the session never had.
    const lost = await lostTurn();
    expect((await goOn(lost.sessionId, 7)).outcome).toBe("not_found");
    expect((await stateOf(lost.sessionId)).turns).toEqual([LOST_TURN]);
  });
});

describe("a turn waiting on a person when its worker gives the lease up", () => {
  const RUNTIME = {
    cliVersion: "2.1.270",
    engine: "claude-agent-sdk",
    profileSha256: "c".repeat(64),
    sdkVersion: "0.3.270",
  };

  /** A turn with one open permission request bound to an approval-wait checkpoint. */
  async function waitingOnPerson() {
    const parking = testWorkerGateway(db, CATALOG, {
      pending: createPostgresWorkerPendingStore(db),
      checkpoints: {
        async verify() {
          return { status: "verified", transcriptBytes: 10, runtime: RUNTIME };
        },
      },
    });
    const worker = await claimedSession(db, parking, owner);
    const next = await parking.nextInput(worker.principal, worker.scope);
    if (!next.input) throw new Error("no input delivered");
    await reachedOutside(worker.sessionId, next.input.turn_id);
    const scope = { ...worker.scope, turn_id: next.input.turn_id };
    const manifestRef = `sessions/${worker.sessionId}/checkpoints/0000000000/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`;
    const requestId = `req_${crypto.randomUUID()}`;
    await parking.registerPending(worker.principal, {
      ...scope,
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
      checkpoint: {
        revision: 0,
        manifest_ref: manifestRef,
        manifest_sha256: "c".repeat(64),
        answers_through: 0,
      },
    });
    return {
      ...worker,
      attemptId: scope.attempt_id,
      scope,
      parking,
      manifestRef,
      requestId,
    };
  }

  async function requestOf(requestId: string) {
    const [row] = await db
      .select({
        parkedAt: pendingRequests.parkedAt,
        resolvedAt: pendingRequests.resolvedAt,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    return {
      parked: row?.parkedAt != null,
      closed: row?.resolvedAt != null,
    };
  }

  const PARKED_TURN = {
    status: "interrupted",
    reason: "input_wait_parked",
    unknown: false,
  };

  test("a checkpoint that still holds parks the turn, as before: nothing ran after it, and the answer goes on", async () => {
    const worker = await waitingOnPerson();
    await leaseEndsIn(worker.attemptId, -1_000);
    await slackWokenSince();

    expect(
      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON),
    ).toEqual(RELEASED);
    // Its thread's status is the Slack role's to set back.
    expect(await slackWokenSince()).toEqual(["turn_ended"]);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([PARKED_TURN]);
    expect(after.session).toEqual(KEPT);
    // The card stays answerable; no receipt says the input failed.
    expect(await requestOf(worker.requestId)).toEqual({
      parked: true,
      closed: false,
    });
    expect(after.receipts.map((receipt) => receipt.code)).not.toContain(
      "WORKER_OWNERSHIP_LOST",
    );
  });

  test("a tool admitted after the checkpoint breaks it: the turn fails as lost and its request closes", async () => {
    const worker = await waitingOnPerson();
    await worker.parking.invalidateApprovalCheckpoint(worker.principal, {
      ...worker.scope,
      manifest_ref: worker.manifestRef,
    });
    await leaseEndsIn(worker.attemptId, -1_000);

    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
    expect(await requestOf(worker.requestId)).toEqual({
      parked: false,
      closed: true,
    });
  });

  test("an answer the worker took after the capture breaks it: the turn fails as lost", async () => {
    const worker = await waitingOnPerson();
    const answers = createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    });
    await answers.answer(owner, worker.sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body: {
        request_id: worker.requestId,
        kind: "permission",
        decision: "allow",
      },
    });
    const polled = await worker.parking.pendingControl(worker.principal, {
      ...worker.scope,
      answers_after: 0,
      settled: [],
    });
    expect(polled.answers).toHaveLength(1);
    await leaseEndsIn(worker.attemptId, -1_000);

    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  test("an attempt the lease sweep already ended has no checkpoint to park on: the turn fails as lost", async () => {
    const worker = await waitingOnPerson();
    await leaseEndsIn(worker.attemptId, -1_000);
    await reconcileExpiredLeases(db, {});

    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([LOST_TURN]);
    expect(after.session).toEqual(KEPT);
  });

  // Set by hand: whatever moves either on a bound session moves its epoch too.
  test.each(["executionGeneration", "authRevision"] as const)(
    "an attempt whose %s is not its session's has no checkpoint to park on: the turn fails as lost",
    async (column) => {
      const worker = await waitingOnPerson();
      const [attempt] = await db
        .select()
        .from(attempts)
        .where(eq(attempts.id, worker.attemptId));
      if (!attempt) throw new Error("no attempt");
      await db
        .update(attempts)
        .set({ [column]: attempt[column] + 1 })
        .where(eq(attempts.id, worker.attemptId));
      await leaseEndsIn(worker.attemptId, -1_000);

      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

      const after = await stateOf(worker.sessionId);
      expect(after.turns).toEqual([LOST_TURN]);
      expect(after.session).toEqual(KEPT);
    },
  );
});

describe("the session after a lost turn", () => {
  test("input queued behind the lost turn is signalled, and the next worker gets it, never the lost turn", async () => {
    // No trace, begun after the time the cut-turn-retry-since command wrote:
    // the waiting input goes on from it, and nothing runs it again.
    await db.insert(installationConfig).values({
      key: CUT_TURN_RETRY_SINCE_KEY,
      value: sql`to_jsonb(clock_timestamp() - interval '1 minute')`,
    });
    const worker = await runningTurn({ trace: false });
    await append(worker.sessionId, "second input");
    await leaseEndsIn(worker.attemptId, -1_000);

    await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([
      LOST_TURN,
      { status: "queued", reason: null, unknown: false },
    ]);
    expect(after.session).toEqual({
      admission: "active",
      status: "queued",
      bound: false,
    });
    expect(after.signalled).toBe(true);

    // The claim's own context check passes: the lost turn is not a gap.
    const next = await launchSession(db, { sessionId: worker.sessionId });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: next.executionId,
        execution_generation: next.generation,
        credential: { kind: "launch_nonce", nonce: next.nonce },
      },
    );
    const delivered = await gateway.nextInput(
      {
        kind: "session",
        attemptId: claimed.attempt_id,
        sessionId: claimed.session_id,
        leaseEpoch: claimed.lease_epoch,
        executionGeneration: claimed.execution_generation,
        authRevision: claimed.auth_revision,
      },
      {
        session_id: claimed.session_id,
        turn_id: null,
        attempt_id: claimed.attempt_id,
        lease_epoch: claimed.lease_epoch,
        execution_generation: claimed.execution_generation,
        auth_revision: claimed.auth_revision,
      },
    );
    expect(delivered.input?.turn_id).toBe("2");
    // Turn 2, with the lost turn's input put first: it came after the
    // checkpoint turn 2 starts from (cut-off-input.test.ts).
    expect(delivered.input?.message).toBe(
      `${NEW_WORKER_LINE}\n\n${CUT_OFF_INPUT_LINE}\n\nfirst input\n\nThe new request:\n\nsecond input`,
    );
    expect((await stateOf(worker.sessionId)).session.admission).toBe("active");
  });

  test("input queued behind a turn its worker's going away failed is signalled, and the session reads queued", async () => {
    const worker = await runningTurn();
    await append(worker.sessionId, "second input");

    await seenGone(worker.executionId);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([
      GONE_TURN,
      { status: "queued", reason: null, unknown: false },
    ]);
    expect(after.session).toEqual({
      admission: "active",
      status: "queued",
      bound: false,
    });
    expect(after.signalled).toBe(true);
  });

  test("a turn before it that no checkpoint covers still holds the session for an operator", async () => {
    const worker = await runningTurn();
    await append(worker.sessionId, "second input");
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.attemptId}:1`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input?.turn_id).toBe("2");
    await reachedOutside(worker.sessionId, "2");

    await seenGone(worker.executionId);

    const after = await stateOf(worker.sessionId);
    expect(after.turns).toEqual([
      { status: "completed", reason: null, unknown: false },
      GONE_TURN,
    ]);
    // The gone turn is not the gap; the completed one before it is.
    expect(after.session).toEqual(HELD);
    const [row] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    if (!row) throw new Error("session vanished");
    expect(await contextGapAttention(db, row)).toEqual({
      code: "CONTEXT_GAP",
      last_ran_turn_id: "1",
      checkpointed_turn_id: null,
    });
  });

  test("a worker with no open turn that gave its lease up settles at once, lease live or not", async () => {
    const worker = await claimedSession(db, gateway, owner);
    await leaseEndsIn(worker.scope.attempt_id, 60_000);

    expect(
      await seenGone(worker.executionId, WORKER_LEASE_LOST_END_REASON),
    ).toEqual(RELEASED);
    const after = await stateOf(worker.sessionId);
    expect(after.session.bound).toBe(false);
    expect(after.session.admission).toBe("active");
    expect(after.turns).toEqual([
      { status: "queued", reason: null, unknown: false },
    ]);
  });
});
