import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { uncoveredWaitMs, type WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "./schema.ts";
import { NEW_WORKER_LINE } from "./sessions/cut-off-input.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { CATALOG } from "./testing/litellm-catalog.ts";
import { claimedSession as claimedTestSession } from "./testing/sessions.ts";

/**
 * a claimed worker whose resource an isolation contract bump made
 * stale is drained, not torn down mid-turn. The store's half: the request
 * stops new turns from being handed out, and says whether one is still open.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");
const LIMITS = { storageLimitBytes: 1e15 };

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

function schedulerStore() {
  return createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => {
      throw new Error("not used");
    },
  });
}

/** A session with its first input, bound to a claimed, pinned launch. */
async function claimedSession() {
  const { sessionId, executionId, principal, scope } = await claimedTestSession(
    db,
    gateway,
    OWNER,
  );
  return { sessionId, ref: { executionId, generation: 1 }, principal, scope };
}

async function append(sessionId: string, message: string) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message,
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
}

async function signalledAt(sessionId: string) {
  const [row] = await db
    .select({ at: unassignedSessions.signaledAt })
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
  return row?.at ?? null;
}

async function drainRequestedAt(executionId: string) {
  const [row] = await db
    .select({ at: workerLaunches.drainRequestedAt })
    .from(workerLaunches)
    .where(eq(workerLaunches.executionId, executionId));
  return row?.at ?? null;
}

/** Ends the turn a worker holds, with or without a checkpoint taken at it. */
async function endTurn(
  claimed: Pick<
    Awaited<ReturnType<typeof claimedSession>>,
    "principal" | "scope"
  >,
  turnId: string,
  withCheckpoint: boolean,
) {
  const { principal, scope } = claimed;
  await gateway.finalize(principal, {
    ...scope,
    turn_id: turnId,
    finalize_key: `${scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: {
      status: "completed",
      reason: null,
      result: null,
      usage: null,
    },
    checkpoint: withCheckpoint
      ? {
          revision: 0,
          manifest_ref: `manifests/${scope.session_id}/0`,
          manifest_sha256: randomBytes(32).toString("hex"),
        }
      : null,
  });
}

/** A claimed session whose first turn ran and finished. */
async function idleSession(withCheckpoint = true) {
  const claimed = await claimedSession();
  const first = await gateway.nextInput(claimed.principal, claimed.scope);
  if (!first.input) throw new Error("no input delivered");
  await endTurn(claimed, first.input.turn_id, withCheckpoint);
  return claimed;
}

describe("launch drain", () => {
  test("the turn running when the drain is asked for is the worker's last: open until it ends, and no new one is handed out", async () => {
    const { sessionId, ref, principal, scope } = await claimedSession();
    const first = await gateway.nextInput(principal, scope);
    if (!first.input) throw new Error("no input delivered");
    await append(sessionId, "second input");

    const store = schedulerStore();
    expect(await store.requestDrain(ref, 60_000)).toEqual({
      awaitsCheckpoint: false,
      busy: true,
      overdue: false,
      requestedForMs: expect.any(Number),
    });
    const requestedAt = await drainRequestedAt(ref.executionId);
    expect(requestedAt).not.toBeNull();
    // Asked again: the first time stands.
    await store.requestDrain(ref, 60_000);
    expect(await drainRequestedAt(ref.executionId)).toEqual(requestedAt);

    // The turn it holds is still its own to finish, redelivered as ever.
    expect((await gateway.nextInput(principal, scope)).input?.turn_id).toBe(
      first.input.turn_id,
    );
    await gateway.finalize(principal, {
      ...scope,
      turn_id: first.input.turn_id,
      finalize_key: `${scope.attempt_id}:${first.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    // The second input waits for the replacement.
    expect((await gateway.nextInput(principal, scope)).input).toBeNull();
    expect(await store.requestDrain(ref, 60_000)).toEqual({
      awaitsCheckpoint: false,
      busy: false,
      overdue: false,
      requestedForMs: expect.any(Number),
    });
  });

  test("a worker still starting up is busy until its first poll, which hands it no turn", async () => {
    const { ref, principal, scope } = await claimedSession();
    const store = schedulerStore();
    // Claimed and restoring: torn down now, it would count as a failed startup.
    expect(await store.requestDrain(ref, 60_000)).toEqual({
      awaitsCheckpoint: false,
      busy: true,
      overdue: false,
      requestedForMs: expect.any(Number),
    });
    expect((await gateway.nextInput(principal, scope)).input).toBeNull();
    expect(await store.requestDrain(ref, 60_000)).toEqual({
      awaitsCheckpoint: false,
      busy: false,
      overdue: false,
      requestedForMs: expect.any(Number),
    });
    const [session] = await db
      .select({
        restoreAttemptId: sessions.restoreAttemptId,
        status: sessions.status,
      })
      .from(sessions)
      .where(eq(sessions.executionId, ref.executionId));
    expect(session).toEqual({ restoreAttemptId: null, status: "queued" });
  });

  test("a drain older than the deadline is overdue, on the database clock", async () => {
    const { ref, principal, scope } = await claimedSession();
    expect((await gateway.nextInput(principal, scope)).input).not.toBeNull();
    const store = schedulerStore();
    await store.requestDrain(ref, 60_000);
    await db
      .update(workerLaunches)
      .set({ drainRequestedAt: new Date(Date.now() - 61_000) })
      .where(eq(workerLaunches.executionId, ref.executionId));
    expect(await store.requestDrain(ref, 60_000)).toEqual({
      awaitsCheckpoint: false,
      busy: true,
      overdue: true,
      requestedForMs: expect.any(Number),
    });
  });

  test("a drain with no deadline is never overdue, and says how long ago it was first asked for", async () => {
    const { ref, principal, scope } = await claimedSession();
    expect((await gateway.nextInput(principal, scope)).input).not.toBeNull();
    const store = schedulerStore();
    await store.requestDrain(ref, null);
    // Past the longest turn time a worker may have (604,800 s) and its 5 minutes.
    await db
      .update(workerLaunches)
      .set({ drainRequestedAt: sql`clock_timestamp() - interval '8 days'` })
      .where(eq(workerLaunches.executionId, ref.executionId));
    const waiting = await store.requestDrain(ref, null);
    expect(waiting?.busy).toBe(true);
    expect(waiting?.overdue).toBe(false);
    expect(waiting?.requestedForMs).toBeGreaterThanOrEqual(691_200_000);
    expect(waiting?.requestedForMs).toBeLessThan(691_260_000);
    // The same request under a deadline is long overdue.
    expect((await store.requestDrain(ref, 60_000))?.overdue).toBe(true);
  });

  test("a launch with no binding, or asked to go, is not drained", async () => {
    const { ref } = await claimedSession();
    const store = schedulerStore();
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, ref.executionId));
    expect(await store.requestDrain(ref, 60_000)).toBeNull();
    expect(
      await store.requestDrain({ ...ref, generation: 2 }, 60_000),
    ).toBeNull();
    expect(await drainRequestedAt(ref.executionId)).toBeNull();
  });
});

describe("replacement drain of a worker whose checkpoint is behind its last turn", () => {
  // 120 s idle, 30 min of background work, the drain's 5 min.
  const WAIT_MS = uncoveredWaitMs(120);
  const UNASKED = {
    awaitsCheckpoint: true,
    busy: false,
    overdue: false,
    requestedForMs: 0,
  };
  const ASKED = {
    awaitsCheckpoint: false,
    overdue: false,
    requestedForMs: expect.any(Number),
  };

  /** Its last turn ended, and its launch was reserved, `ms` ago. */
  async function endedAgo(
    claimed: { sessionId: string; ref: { executionId: string } },
    ms: number,
  ) {
    const at = new Date(Date.now() - ms);
    await db
      .update(turns)
      .set({ endedAt: at })
      .where(eq(turns.sessionId, claimed.sessionId));
    await db
      .update(workerLaunches)
      .set({ slotReservedAt: at })
      .where(eq(workerLaunches.executionId, claimed.ref.executionId));
  }

  test("it is not asked and nothing is written; the input that comes is its own to run, the drain is asked during that turn, and it is free to go once the turn has ended", async () => {
    const claimed = await idleSession(false);
    const { sessionId, ref, principal, scope } = claimed;
    const store = schedulerStore();
    expect(WAIT_MS).toBe(2_220_000);
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual(UNASKED);
    expect(await drainRequestedAt(ref.executionId)).toBeNull();

    await append(sessionId, "while it waits");
    // Queued and not handed out yet: still its own, and still unasked.
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual(UNASKED);
    const next = await gateway.nextInput(principal, scope);
    expect(next.input?.message).toBe("while it waits");
    expect(next.draining).not.toBe(true);

    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: true,
    });
    expect(await drainRequestedAt(ref.executionId)).not.toBeNull();
    if (!next.input) throw new Error("no input delivered");
    await endTurn(claimed, next.input.turn_id, true);
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: false,
    });
  });

  test("the checkpoint alone decides: of two workers idle alike, the one whose last turn is covered is asked at once", async () => {
    const uncovered = await idleSession(false);
    const covered = await idleSession(true);
    const store = schedulerStore();
    expect(await store.requestDrain(uncovered.ref, null, WAIT_MS)).toEqual(
      UNASKED,
    );
    expect(await store.requestDrain(covered.ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: false,
    });
    expect(await drainRequestedAt(uncovered.ref.executionId)).toBeNull();
    expect(await drainRequestedAt(covered.ref.executionId)).not.toBeNull();
  });

  test("it is asked once the time it would have gone by itself has passed, on the database clock from its last turn's end", async () => {
    const claimed = await idleSession(false);
    const store = schedulerStore();
    await endedAgo(claimed, WAIT_MS - 60_000);
    expect(await store.requestDrain(claimed.ref, null, WAIT_MS)).toEqual(
      UNASKED,
    );
    await endedAgo(claimed, WAIT_MS + 60_000);
    expect(await store.requestDrain(claimed.ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: false,
    });
    expect(await drainRequestedAt(claimed.ref.executionId)).not.toBeNull();
  });

  test("with no wait passed it is asked at once, and without an end to the wait it is never past it", async () => {
    const urgent = await idleSession(false);
    const store = schedulerStore();
    expect(await store.requestDrain(urgent.ref, 60_000, null)).toEqual({
      ...ASKED,
      busy: false,
    });
    expect(await drainRequestedAt(urgent.ref.executionId)).not.toBeNull();

    const unread = await idleSession(false);
    await endedAgo(unread, 100 * WAIT_MS);
    expect(
      await store.requestDrain(unread.ref, null, uncoveredWaitMs(null)),
    ).toEqual(UNASKED);
    expect(await drainRequestedAt(unread.ref.executionId)).toBeNull();
  });

  test.each([
    ["pausing", "background_writer", true],
    ["closing", "background_writer", true],
    // Nothing a stop of the work would end.
    ["pausing", "publish_failed", false],
    ["active", "background_writer", false],
  ] as const)(
    "a session %s over a save held by %s: asked at once is %p",
    async (admissionState, checkpointPendingReason, asked) => {
      const { ref, scope, sessionId } = await idleSession(false);
      await db
        .update(sessions)
        .set({
          admissionState,
          checkpointPendingReason,
          checkpointPendingAttemptId: scope.attempt_id,
        })
        .where(eq(sessions.id, sessionId));

      expect(
        await schedulerStore().requestDrain(ref, null, WAIT_MS),
      ).toMatchObject({ awaitsCheckpoint: !asked });
      expect((await drainRequestedAt(ref.executionId)) !== null).toBe(asked);
    },
  );

  test("a session whose pause waited for background work is paused once the worker asked has saved and gone", async () => {
    const { principal, ref, scope, sessionId } = await idleSession(false);
    await db
      .update(sessions)
      .set({
        admissionState: "pausing",
        checkpointPendingReason: "background_writer",
        checkpointPendingAttemptId: scope.attempt_id,
      })
      .where(eq(sessions.id, sessionId));
    await schedulerStore().requestDrain(ref, null, WAIT_MS);

    await gateway.commitCheckpoint(principal, {
      ...scope,
      turn_id: "1",
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${sessionId}/0`,
        manifest_sha256: randomBytes(32).toString("hex"),
      },
    });
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: ref.executionId,
      now: new Date(),
    });

    const [session] = await db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.admission).toBe("paused");
  });

  test("a drain asked of it before stands", async () => {
    const { ref } = await idleSession(false);
    const store = schedulerStore();
    await store.requestDrain(ref, null);
    const requestedAt = await drainRequestedAt(ref.executionId);
    expect(requestedAt).not.toBeNull();
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: false,
    });
    expect(await drainRequestedAt(ref.executionId)).toEqual(requestedAt);
  });

  test("a worker still starting up is asked as before", async () => {
    const { ref } = await claimedSession();
    const store = schedulerStore();
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual({
      ...ASKED,
      busy: true,
    });
    expect(await drainRequestedAt(ref.executionId)).not.toBeNull();
  });

  test("left unasked, a worker whose session left background work running is still one a seat handover asks", async () => {
    const { sessionId, ref, scope } = await idleSession(false);
    await db
      .update(sessions)
      .set({
        checkpointPendingReason: "background_writer",
        checkpointPendingAttemptId: scope.attempt_id,
      })
      .where(eq(sessions.id, sessionId));
    const store = schedulerStore();
    expect(await store.requestDrain(ref, null, WAIT_MS)).toEqual(UNASKED);
    expect(
      (await store.backgroundWaits("local_docker")).workers.map(
        (w) => w.executionId,
      ),
    ).toEqual([ref.executionId]);
    expect(await store.requestSeatHandover(ref, 0)).toBe("requested");
    // And a slot wanted elsewhere does not take it down uncaptured.
    expect(await store.requestIdleStop(ref)).not.toBe("requested");
    expect(await drainRequestedAt(ref.executionId)).toBeNull();
  });
});

describe("idle stop", () => {
  test("an idle worker is listed, asked to stop, told so on its next poll, and handed no new input", async () => {
    const { sessionId, ref, principal, scope } = await idleSession();
    const store = schedulerStore();
    const listed = await store.idleWorkers("local_docker");
    expect(listed.stopping).toEqual([]);
    expect(listed.idle.map((w) => w.executionId)).toEqual([ref.executionId]);
    expect(listed.idle[0]?.sessionId).toBe(sessionId);

    expect(await store.requestIdleStop(ref)).toBe("requested");
    expect(await drainRequestedAt(ref.executionId)).not.toBeNull();
    // Asked once: a second ask finds it already on its way out.
    expect(await store.requestIdleStop(ref)).toBe("moved_on");
    expect((await store.idleWorkers("local_docker")).stopping).toEqual([
      { ...ref, image: expect.anything(), sessionId },
    ]);

    await append(sessionId, "after the stop");
    const next = await gateway.nextInput(principal, scope);
    expect(next.input).toBeNull();
    expect(next.draining).toBe(true);
  });

  test("input sent after the stop request is signalled from when it came once the worker is gone, and the next worker runs it", async () => {
    const { sessionId, ref } = await idleSession();
    const store = schedulerStore();
    expect(await store.requestIdleStop(ref)).toBe("requested");
    await append(sessionId, "after the stop");
    // Its worker still holds the session: nothing signals it yet.
    expect(await signalledAt(sessionId)).toBeNull();
    const cameAt = new Date(Date.now() - 10 * 60_000);
    await db
      .update(turns)
      .set({ createdAt: cameAt })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "queued")));

    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: ref.executionId,
      now: new Date(),
    });

    expect(await signalledAt(sessionId)).toEqual(cameAt);
    const next = await launchSession(db, { sessionId });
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
    expect(delivered.input?.message).toBe(
      `${NEW_WORKER_LINE}\n\nafter the stop`,
    );
    const [session] = await db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.admission).toBe("active");
  });

  test("a worker asked to stop and gone with no input waiting leaves its session unsignalled", async () => {
    const { sessionId, ref } = await idleSession();
    expect(await schedulerStore().requestIdleStop(ref)).toBe("requested");

    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: ref.executionId,
      now: new Date(),
    });

    expect(await signalledAt(sessionId)).toBeNull();
  });

  test("a worker with a turn open is not idle, nor one awaiting a person's answer", async () => {
    const { sessionId, ref, principal, scope } = await claimedSession();
    const first = await gateway.nextInput(principal, scope);
    if (!first.input) throw new Error("no input delivered");
    const store = schedulerStore();
    expect((await store.idleWorkers("local_docker")).idle).toEqual([]);
    expect(await store.requestIdleStop(ref)).toBe("not_idle");

    await db
      .update(turns)
      .set({ status: "needs_input" })
      .where(eq(turns.sessionId, sessionId));
    expect((await store.idleWorkers("local_docker")).idle).toEqual([]);
    expect(await store.requestIdleStop(ref)).toBe("not_idle");
    expect(await drainRequestedAt(ref.executionId)).toBeNull();
  });

  test("a worker still starting up, or with input queued for it, is not idle", async () => {
    const { ref } = await claimedSession();
    const store = schedulerStore();
    // Claimed, first input queued, no poll yet.
    expect((await store.idleWorkers("local_docker")).idle).toEqual([]);
    expect(await store.requestIdleStop(ref)).toBe("not_idle");

    const idle = await idleSession();
    await append(idle.sessionId, "queued for it");
    expect(
      (await store.idleWorkers("local_docker")).idle.map((w) => w.executionId),
    ).not.toContain(idle.ref.executionId);
    expect(await store.requestIdleStop(idle.ref)).toBe("not_idle");
  });

  test("a worker drained with a turn open is not counted as on its way out", async () => {
    const { ref, principal, scope } = await claimedSession();
    const first = await gateway.nextInput(principal, scope);
    if (!first.input) throw new Error("no input delivered");
    const store = schedulerStore();
    expect((await store.requestDrain(ref, 60_000))?.busy).toBe(true);
    const listed = await store.idleWorkers("local_docker");
    expect(listed.stopping).toEqual([]);
    expect(listed.idle).toEqual([]);
  });

  test("a worker whose last turn no checkpoint covers is not asked to stop", async () => {
    const { ref } = await idleSession(false);
    const store = schedulerStore();
    expect(await store.requestIdleStop(ref)).toBe("uncovered");
    expect(await drainRequestedAt(ref.executionId)).toBeNull();
  });

  test("a session whose checkpoint did not commit is not idle", async () => {
    const { sessionId, ref } = await idleSession();
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "checkpoint_failed" })
      .where(eq(sessions.id, sessionId));
    const store = schedulerStore();
    expect((await store.idleWorkers("local_docker")).idle).toEqual([]);
    expect(await store.requestIdleStop(ref)).toBe("not_idle");
  });

  test("idle workers come longest idle first", async () => {
    const a = await idleSession();
    const b = await idleSession();
    await db
      .update(turns)
      .set({ endedAt: new Date(Date.now() - 60_000) })
      .where(eq(turns.sessionId, b.sessionId));
    await db
      .update(workerLaunches)
      .set({ slotReservedAt: new Date(Date.now() - 120_000) });
    const store = schedulerStore();
    expect(
      (await store.idleWorkers("local_docker")).idle.map((w) => w.executionId),
    ).toEqual([b.ref.executionId, a.ref.executionId]);
  });
});
