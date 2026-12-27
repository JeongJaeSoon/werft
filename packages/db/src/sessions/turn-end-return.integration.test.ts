import { afterEach, describe, expect, test } from "bun:test";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  entrustedSeats,
  type LaunchIntent,
  type ManagedExecution,
  ownerThreshold,
  runScheduler,
  SEAT_RULES,
  type SeatSettings,
  type SessionCatalog,
  type TerminateExecutionResult,
  type TurnYieldSettings,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle as drizzleNode } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool, type PoolClient } from "pg";
import {
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  pendingRequests,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { planLaunchFor, TEST_QUEUE } from "../testing/launches.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { parkDueRequests } from "./timed-park.ts";
import { TURN_END_RETURN_LOCK } from "./turn-end-return.ts";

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
const BUDGET = { costUsd: 1_000, tokens: null };
const HOLD_S = SEAT_RULES.slotHoldSec;
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };
const NO_LOGS = { error: () => {}, info: () => {}, warn: () => {} };
/** A turn is asked once it ran past long work's turn time. */
const YIELD_S = SEAT_RULES.longTurnSec;
const YIELD: TurnYieldSettings = { enabled: true, holdSec: HOLD_S };
/** Half an hour: a turn that ran it is long work by far. */
const RAN_LONG_S = 1_800;
/** A second past the wait after which a short session asks a yield. */
const ASK_S = SEAT_RULES.yieldAskAfterWaitMs / 1_000 + 1;
const NO_YIELD: TurnYieldSettings = { ...YIELD, enabled: false };

/** A provider that already runs what the test launched, and records the rest. */
class RunningBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly running = new Map<string, ManagedExecution>();
  readonly launched: string[] = [];

  runs(executionId: string, sessionId: string) {
    this.running.set(executionId, {
      current: true,
      executionId,
      generation: 1,
      providerRef: `ctr-${executionId}`,
      sessionId,
      state: "running",
    });
  }

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    return reference;
  }

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    if (!this.running.has(intent.executionId)) {
      await intent.issueBootstrapNonce();
      this.launched.push(intent.sessionId);
    }
    const providerRef = `ctr-${intent.executionId}`;
    this.running.set(intent.executionId, {
      current: true,
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef,
      sessionId: intent.sessionId,
      state: "running",
    });
    return { created: true, providerRef, state: "running" };
  }

  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const found = this.running.get(ref.executionId);
    return {
      found: found !== undefined,
      observedAt: new Date(),
      providerRef: found?.providerRef ?? null,
      state: found ? "running" : "unknown",
    };
  }

  async listManaged(): Promise<ManagedExecution[]> {
    return [...this.running.values()];
  }

  async terminate(ref: ExecutionRef): Promise<TerminateExecutionResult> {
    const found = this.running.get(ref.executionId);
    if (!found) return { outcome: "absent" };
    this.running.delete(ref.executionId);
    return { outcome: "terminated", providerRef: found.providerRef };
  }
}

type Opened = {
  db: Database;
  connectForLock: Parameters<
    typeof createPostgresSchedulerStore
  >[1]["connectForLock"];
  close: () => Promise<void>;
};

/** Sessions, their workers and the line, as the tests below set them up. */
function stage({ db, connectForLock }: Opened) {
  const plain = testWorkerGateway(db, CATALOG);
  const judging = (seats: SeatSettings) =>
    testWorkerGateway(db, CATALOG, {
      options: {
        sessionBudget: BUDGET,
        leaseTtlMs: 60_000,
        sleep: async () => {},
        seats,
      },
    });
  const store = createPostgresSchedulerStore(db, {
    sessionBudget: BUDGET,
    connectForLock,
  });
  const backend = new RunningBackend();

  /** Every turn of the session, and its launch, are this owner's. */
  async function ownedBy(sessionId: string, who: string) {
    const owner = queueOwnerKeySchema.parse(who);
    await db
      .update(turns)
      .set({ queueOwner: owner })
      .where(eq(turns.sessionId, sessionId));
    await db
      .update(workerLaunches)
      .set({ queueOwner: owner })
      .where(eq(workerLaunches.sessionId, sessionId));
  }

  /**
   * A session bound to a worker that holds a slot. `ended`: its first turn
   * ran and finished (under a checkpoint unless `uncovered`) and a second
   * is queued. Otherwise its first turn is still running.
   */
  async function attached(
    who: string,
    state: {
      ended: boolean;
      heldS?: number;
      uncovered?: true;
      /** Nothing queued behind the turn that ended: the worker idles. */
      idle?: true;
    },
  ) {
    const principal = testCaller(crypto.randomUUID());
    const worker = await claimedSession(db, plain, principal);
    backend.runs(worker.executionId, worker.sessionId);
    const first = await plain.nextInput(worker.principal, worker.scope);
    if (!first.input) throw new Error("no input delivered");
    if (state.ended) {
      await plain.finalize(worker.principal, {
        ...worker.scope,
        turn_id: first.input.turn_id,
        finalize_key: `${worker.scope.attempt_id}:${first.input.turn_id}`,
        final_source_sequence: 0,
        terminal: {
          status: "completed",
          reason: null,
          result: null,
          usage: null,
        },
        checkpoint: state.uncovered
          ? null
          : {
              revision: 0,
              manifest_ref: `manifests/${worker.sessionId}/0`,
              manifest_sha256: "c".repeat(64),
            },
      });
    }
    if (state.ended && !state.idle) {
      const appended = await createPostgresSessionUnitOfWork(
        db,
      ).appendInputAtomic({
        principal,
        sessionId: worker.sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        message: "second input",
        limits: LIMITS,
      });
      expect(appended.outcome).toBe("accepted");
    }
    await ownedBy(worker.sessionId, who);
    await db
      .update(workerLaunches)
      .set({
        slotReservedAt: sql`clock_timestamp() - ${state.heldS ?? 0} * interval '1 second'`,
      })
      .where(eq(workerLaunches.executionId, worker.executionId));
    // Planned to launch, as it is when it comes back in line.
    await planLaunchFor(db, worker.sessionId);
    return { ...worker, caller: principal };
  }

  /**
   * A session in line with its first turn queued, for `waitedS` seconds: by
   * default a second past the wait after which a short session asks a turn
   * to yield.
   */
  async function inLine(
    who: string,
    waitedS = ASK_S,
    /** The session's plan: a runtime launches, `null` holds, `"none"` has none. */
    plan: Parameters<typeof planLaunchFor>[2] | "none" = "standard",
  ) {
    const { sessionId } = await newPartitionedSession(db, "turn-end");
    await ownedBy(sessionId, who);
    await db
      .update(turns)
      .set({
        queueSince: sql`clock_timestamp() - ${waitedS} * interval '1 second'`,
      })
      .where(eq(turns.sessionId, sessionId));
    if (plan !== "none") await planLaunchFor(db, sessionId, plan);
    return sessionId;
  }

  const seats = (slotLimit: number): SeatSettings => ({
    slotLimit,
    ownerSharePercent: SEAT_RULES.ownerSharePercent,
    slotHoldSec: SEAT_RULES.slotHoldSec,
    longTurnSec: SEAT_RULES.longTurnSec,
  });

  /** The worker asks for its next turn, its slot judged with `seats`. */
  const turnEnd = (
    worker: Awaited<ReturnType<typeof attached>>,
    slotLimit: number,
    over: Partial<SeatSettings> = {},
  ) =>
    judging({ ...seats(slotLimit), ...over }).nextInput(
      worker.principal,
      worker.scope,
    );

  /** The session's finished turns ran long, the last ended just now. */
  async function ranLong(sessionId: string) {
    await db
      .update(turns)
      .set({
        startedAt: sql`clock_timestamp() - ${RAN_LONG_S + 60} * interval '1 second'`,
        endedAt: sql`clock_timestamp() - interval '30 seconds'`,
      })
      .where(
        and(eq(turns.sessionId, sessionId), eq(turns.status, "completed")),
      );
  }

  /** The session's running turn has been open past the long-turn time. */
  async function openLong(sessionId: string) {
    await db
      .update(turns)
      .set({
        startedAt: sql`clock_timestamp() - ${SEAT_RULES.longTurnSec + 60} * interval '1 second'`,
      })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));
  }

  async function stateOf(worker: Awaited<ReturnType<typeof attached>>) {
    const [row] = await db
      .select({
        attempt: attempts.state,
        drainRequestedAt: workerLaunches.drainRequestedAt,
        slotReleasedAt: workerLaunches.slotReleasedAt,
        admission: sessions.admissionState,
      })
      .from(attempts)
      .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
      .innerJoin(
        workerLaunches,
        eq(workerLaunches.executionId, attempts.executionId),
      )
      .where(eq(attempts.id, worker.scope.attempt_id));
    const queued = await db
      .select({ status: turns.status })
      .from(turns)
      .where(
        and(eq(turns.sessionId, worker.sessionId), eq(turns.status, "queued")),
      );
    return { ...row, queuedTurns: queued.length };
  }

  /** The worker is gone: its slot comes back and its session is signalled. */
  async function gone(worker: Awaited<ReturnType<typeof attached>>) {
    backend.running.delete(worker.executionId);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
  }

  /** A pass; `turnYield` left out, no turn is asked to yield. */
  const pass = (slotLimit: number, turnYield: TurnYieldSettings = NO_YIELD) =>
    runScheduler({
      backend,
      image: "sha256:worker",
      installedIsolation: { standard: true, highest: false },
      logger: NO_LOGS,
      resources: RESOURCES,
      slotLimit,
      store,
      turnYield: async () => turnYield,
    });

  /** The session's running turn started `seconds` ago. */
  async function ranFor(sessionId: string, seconds: number) {
    await db
      .update(turns)
      .set({
        startedAt: sql`clock_timestamp() - ${seconds} * interval '1 second'`,
      })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));
  }

  /** The worker's poll; an image that knows a boundary stop says so. */
  const polling = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
  });
  const poll = (
    worker: Awaited<ReturnType<typeof attached>>,
    turnId: string,
    knowsStop = true,
  ) =>
    polling.pendingControl(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      ...(knowsStop ? { capabilities: { boundary_stop: true } } : {}),
      answers_after: 0,
    });

  /** The worker's running turn asks a person, with a checkpoint to park on. */
  const asking = testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: BUDGET,
      leaseTtlMs: 60_000,
      sleep: async () => {},
      pendingTtlMs: 1_800_000,
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
  async function asks(worker: Awaited<ReturnType<typeof attached>>) {
    const requestId = `req_${crypto.randomUUID()}`;
    await asking.registerPending(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      request_id: requestId,
      input_hash: "a".repeat(64),
      request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      announce: { tool_use_id: `toolu_${requestId}`, tool: "Bash" },
      checkpoint: {
        revision: 0,
        manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
        manifest_sha256: "c".repeat(64),
        answers_through: 0,
      },
      timed_park: true,
    });
    return requestId;
  }

  return {
    asks,
    attached,
    backend,
    db,
    gateway: plain,
    gone,
    inLine,
    openLong,
    pass,
    poll,
    ranFor,
    ranLong,
    stateOf,
    store,
    turnEnd,
  };
}

/**
 * A session in line whose last turn ran past the long-turn time today. Its
 * slot came back before the hold time, so no rule against trading a slot
 * to and fro keeps it out.
 */
async function longInLine(s: ReturnType<typeof stage>, who = "agent:b") {
  const worker = await s.attached(who, { ended: true });
  await s.ranLong(worker.sessionId);
  await s.gone(worker);
  await s.db
    .update(workerLaunches)
    .set({
      slotReleasedAt: sql`clock_timestamp() - ${HOLD_S + 10} * interval '1 second'`,
    })
    .where(eq(workerLaunches.sessionId, worker.sessionId));
  return worker.sessionId;
}

function turnEndReturn(open: () => Promise<Opened>) {
  let opened: Opened | undefined;
  const staged = async () => {
    opened = await open();
    return stage(opened);
  };
  afterEach(async () => {
    await opened?.close();
    opened = undefined;
  });

  test("a worker of an owner running many hands its slot back at the turn's end when another owner waits", async () => {
    const s = await staged();
    expect(ownerThreshold(2)).toBe(1);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.attached("agent:a", { ended: false });
    const waiting = await s.inLine("agent:b");

    const answer = await s.turnEnd(a1, 2);
    expect(answer.input).toBeNull();
    expect(answer.draining).toBe(true);
    // Only the attempt says so: the launch row is another lock order's.
    expect(await s.stateOf(a1)).toEqual({
      attempt: "draining",
      drainRequestedAt: null,
      slotReleasedAt: null,
      admission: "active",
      queuedTurns: 1,
    });
    // Asked again, it is told the same and handed nothing.
    expect((await s.turnEnd(a1, 2)).draining).toBe(true);

    await s.gone(a1);
    // The turn left queued: the session is in line from when its slot came
    // back, behind the owner it gave way to, and nothing was lost to recovery.
    const facts = await s.store.inspectDemand({ limit: 10 });
    const back = facts.waiting.find((w) => w.sessionId === a1.sessionId);
    expect(back?.releasedAt).not.toBeNull();
    expect(back?.releasedAt?.getTime()).toBeGreaterThan(
      back?.since.getTime() ?? Number.POSITIVE_INFINITY,
    );
    await s.pass(2);
    expect(s.backend.launched).toEqual([waiting]);
    const [session] = await s.db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, a1.sessionId));
    expect(session?.admission).toBe("active");
    expect((await s.stateOf(a1)).queuedTurns).toBe(1);
  }, 60_000);

  test("the turn left queued runs on the next worker, in line from when its slot was given back", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    const waiting = await s.inLine("agent:b");
    expect((await s.turnEnd(a1, 1)).draining).toBe(true);
    await s.gone(a1);
    await s.pass(1);
    expect(s.backend.launched).toEqual([waiting]);
    // The other owner's worker goes in its turn, and the slot comes round.
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, waiting));
    if (!launch) throw new Error("no launch reserved");
    s.backend.running.delete(launch.executionId);
    await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
      executionId: launch.executionId,
      now: new Date(),
    });
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, waiting));
    await s.pass(1);
    expect(s.backend.launched).toEqual([waiting, a1.sessionId]);
  }, 60_000);

  test("an owner running many gives a slot back before the hold time; a session running few keeps its slot until then", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true });
    await s.attached("agent:a", { ended: false });
    const b1 = await s.attached("agent:b", { ended: true });
    await s.inLine("agent:new");
    // Three slots of three, many from one: `a` runs two, `b` one.
    expect(ownerThreshold(3)).toBe(1);
    expect((await s.turnEnd(b1, 3)).input?.message).toBe("second input");
    expect((await s.stateOf(b1)).attempt).toBe("running");
    expect((await s.turnEnd(a1, 3)).draining).toBe(true);
  }, 60_000);

  test("past the hold time a session gives its slot to its owner's session that waited the hold time, and to none that waited less", async () => {
    const s = await staged();
    const kept = await s.attached("agent:a", {
      ended: true,
      heldS: HOLD_S + 1,
    });
    await s.inLine("agent:a", HOLD_S - 30);
    expect((await s.turnEnd(kept, 1)).input?.message).toBe("second input");

    const given = await s.attached("agent:c", {
      ended: true,
      heldS: HOLD_S + 1,
    });
    await s.inLine("agent:c", HOLD_S + 30);
    expect((await s.turnEnd(given, 2)).draining).toBe(true);
  }, 60_000);

  test("a session its plan holds is no one waiting: the slot is kept for the turn that ended, and given back once a session with a plan, or none yet, waits", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.attached("agent:a", { ended: false });
    await s.inLine("agent:b", ASK_S, null);
    expect((await s.turnEnd(a1, 2)).input?.message).toBe("second input");
    expect((await s.stateOf(a1)).attempt).toBe("running");

    const a2 = await s.attached("agent:c", { ended: true, heldS: HOLD_S + 1 });
    await s.attached("agent:c", { ended: false });
    await s.inLine("agent:d", ASK_S, "none");
    expect((await s.turnEnd(a2, 4)).draining).toBe(true);

    const a3 = await s.attached("agent:e", { ended: true, heldS: HOLD_S + 1 });
    await s.attached("agent:e", { ended: false });
    await s.inLine("agent:f", ASK_S, "standard");
    expect((await s.turnEnd(a3, 6)).draining).toBe(true);
  }, 60_000);

  test("with a slot free for everyone ahead the next turn is handed over", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.inLine("agent:b");
    const answer = await s.turnEnd(a1, 2);
    expect(answer.input?.message).toBe("second input");
    expect((await s.stateOf(a1)).attempt).toBe("running");
  }, 60_000);

  test("a warm worker with no session takes none of the slots counted: the next turn is handed over", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    const warm = await s.store.reserveWarm({
      backend: "local_docker",
      image: "sha256:worker",
      now: new Date(),
      resources: RESOURCES,
      runtime: "standard",
      slotLimit: 2,
      warmSeats: 1,
    });
    expect(warm).not.toBeNull();
    await s.inLine("agent:b");
    expect((await s.turnEnd(a1, 2)).input?.message).toBe("second input");
  }, 60_000);

  test("a turn the attempt already holds is always handed back to it", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: false, heldS: HOLD_S + 1 });
    await s.inLine("agent:b");
    const again = await s.turnEnd(a1, 1);
    expect(again.input?.turn_id).toBe("1");
    expect(again.draining).toBeUndefined();
    expect((await s.stateOf(a1)).attempt).toBe("running");
  }, 60_000);

  test("a worker whose last turn no checkpoint covers is not asked to hand back", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", {
      ended: true,
      heldS: HOLD_S + 1,
      uncovered: true,
    });
    await s.inLine("agent:b");
    const answer = await s.turnEnd(a1, 1);
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("handing a slot back never leaves a session to recovery", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.inLine("agent:b");
    expect((await s.turnEnd(a1, 1)).draining).toBe(true);
    await s.gone(a1);
    const [session] = await s.db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, a1.sessionId));
    expect(session).toEqual({ admission: "active" });
    const all = await s.db
      .select({ sequence: turns.sequence, status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, a1.sessionId))
      .orderBy(turns.sequence);
    expect(all).toEqual([
      { sequence: 1, status: "completed" },
      { sequence: 2, status: "queued" },
    ]);
  }, 60_000);

  test("a slot on its way back at a turn's end is counted by the scheduler pass, which asks no idle worker to stop for the same session in line", async () => {
    const s = await staged();
    const leaving = await s.attached("agent:a", {
      ended: true,
      heldS: HOLD_S + 1,
    });
    const idle = await s.attached("agent:c", { ended: true, idle: true });
    await s.inLine("agent:b");
    expect((await s.turnEnd(leaving, 2)).draining).toBe(true);

    const workers = await s.store.idleWorkers("local_docker");
    expect(workers.stopping.map((w) => w.executionId)).toEqual([
      leaving.executionId,
    ]);
    expect(workers.idle.map((w) => w.executionId)).toEqual([idle.executionId]);
    const summary = await s.pass(2);
    expect(summary.idleWorkersStopped).toEqual([]);
    expect((await s.stateOf(idle)).drainRequestedAt).toBeNull();
  }, 60_000);

  test("a turn's end judges by the installation's own percent", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true });
    await s.attached("agent:a", { ended: false });
    await s.inLine("agent:b");
    // Two slots are few at 100%, and many at the default percent.
    expect(ownerThreshold(2, 100)).toBe(2);
    const inside = await s.turnEnd(a1, 2, { ownerSharePercent: 100 });
    expect(inside.input?.message).toBe("second input");
    expect(inside.draining).toBeUndefined();
  }, 60_000);

  test("a turn running past the long-turn time is not cut; a session past its day's run time is long work in line", async () => {
    const s = await staged();
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);
    const long = await longInLine(s);
    const short = await s.inLine("agent:d");

    const facts = await s.store.inspectDemand({ limit: 10 });
    const read = new Map<string, boolean>(
      facts.waiting.map((w) => [w.sessionId, w.long]),
    );
    expect(read.get(long)).toBe(true);
    expect(read.get(short)).toBe(false);
    const [turn] = await s.db
      .select({ status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, open.sessionId));
    expect(turn?.status).toBe("running");
  }, 60_000);

  test("a long session that held its slot the hold time hands it back at its turn's end to the long work in line", async () => {
    const s = await staged();
    const waiting = await longInLine(s);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.ranLong(a1.sessionId);
    await s.attached("agent:c", { ended: false });

    expect((await s.turnEnd(a1, 2)).draining).toBe(true);
    await s.gone(a1);
    await s.pass(2);
    expect(s.backend.launched).toContain(waiting);
  }, 60_000);

  test("a long session whose next turn a person sent is short work at its turn's end: it keeps its slot when only long work waits", async () => {
    const s = await staged();
    await longInLine(s);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.ranLong(a1.sessionId);
    await s.db
      .update(turns)
      .set({ sentByPerson: true })
      .where(and(eq(turns.sessionId, a1.sessionId), eq(turns.sequence, 2)));
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);

    const answer = await s.turnEnd(a1, 2);
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("a short session whose next turn is queued keeps its slot at its turn's end when only long work waits", async () => {
    const s = await staged();
    await longInLine(s);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);

    const answer = await s.turnEnd(a1, 2);
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("a short session with no turn queued keeps no slot from the long work in line: the pass asks its idle worker to stop, and the long work launches in the slot it leaves", async () => {
    const s = await staged();
    const waiting = await longInLine(s);
    const idle = await s.attached("agent:a", { ended: true, idle: true });

    const summary = await s.pass(1);
    expect(summary.idleWorkersStopped.map((ref) => ref.executionId)).toEqual([
      idle.executionId,
    ]);
    await s.gone(idle);
    await s.pass(1);
    expect(s.backend.launched).toEqual([waiting]);
  }, 60_000);

  test("a short session whose turn waits on a person keeps no slot from the long work in line: its park is brought forward", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.asks(a);
    await longInLine(s);

    const pass = await s.pass(1);
    expect(pass.parksHastened.map((ref) => ref.executionId)).toEqual([
      a.executionId,
    ]);
  }, 60_000);

  test("long work in line is reserved the free slot though a long turn holds the other: the reservation counts the slots held and nothing else", async () => {
    const s = await staged();
    const waiting = await longInLine(s);
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);
    const reserve = (slotLimit: number) =>
      s.store.reserveLaunch({
        backend: "local_docker",
        image: "sha256:worker",
        now: new Date(),
        queue: TEST_QUEUE,
        resources: RESOURCES,
        sessionId: waiting,
        slotLimit,
      });
    expect(await reserve(1)).toBeNull();
    expect(await reserve(2)).not.toBeNull();
  }, 60_000);

  describe("at a turn's end a session whose turn just ran the long-turn time is long work", () => {
    /**
     * Two slots, both taken: the session asking, whose turn ran `ranS` and
     * ended, and a running turn of the owner whose short session waits. Long
     * work gives that session its slot; short work keeps it, as its owner
     * then runs fewer.
     */
    const handsBack = async (
      ranS: number,
      next: { sentByPerson?: boolean; requesterKind?: string } = {},
    ) => {
      const s = await staged();
      expect(SEAT_RULES.longTurnSec).toBe(300);
      const a1 = await s.attached("agent:a", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      await s.db
        .update(turns)
        .set({
          startedAt: sql`clock_timestamp() - ${ranS + 30} * interval '1 second'`,
          endedAt: sql`clock_timestamp() - interval '30 seconds'`,
        })
        .where(
          and(eq(turns.sessionId, a1.sessionId), eq(turns.status, "completed")),
        );
      if (Object.keys(next).length > 0) {
        await s.db
          .update(turns)
          .set(next)
          .where(and(eq(turns.sessionId, a1.sessionId), eq(turns.sequence, 2)));
      }
      await s.attached("agent:same", { ended: false });
      await s.inLine("agent:same");
      const answer = await s.turnEnd(a1, 2);
      return answer.draining === true;
    };

    test("a turn that ran exactly the long-turn time is long work", async () => {
      expect(await handsBack(300)).toBe(true);
    }, 60_000);

    test("a second short of the long-turn time is short work", async () => {
      expect(await handsBack(299)).toBe(false);
    }, 60_000);

    test("a turn that ran six minutes with a person's turn next: short work, it keeps its slot", async () => {
      expect(await handsBack(360, { sentByPerson: true })).toBe(false);
    }, 60_000);

    test("a turn that ran four minutes with a bot's turn next: long work, it hands its slot to the short session in line", async () => {
      expect(await handsBack(240, { requesterKind: "slack_bot" })).toBe(true);
    }, 60_000);

    test("a turn that ran four minutes with a key's turn next: short work, it keeps its slot", async () => {
      expect(await handsBack(240, { requesterKind: "api_key" })).toBe(false);
    }, 60_000);

    test("the slot it hands back goes to the short session it was handed back for: in line the session is long work too, behind that short session, and older long work waits on", async () => {
      const s = await staged();
      const older = await longInLine(s, "agent:z");
      const a1 = await s.attached("agent:a", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      await s.db
        .update(turns)
        .set({
          startedAt: sql`clock_timestamp() - ${360 + 30} * interval '1 second'`,
          endedAt: sql`clock_timestamp() - interval '30 seconds'`,
        })
        .where(
          and(eq(turns.sessionId, a1.sessionId), eq(turns.status, "completed")),
        );
      const holder = await s.attached("agent:same", { ended: false });
      const short = await s.inLine("agent:same");
      const name = (id: string) =>
        id === a1.sessionId
          ? "A"
          : id === short
            ? "Q"
            : id === older
              ? "L"
              : id;

      expect((await s.turnEnd(a1, 2)).draining).toBe(true);
      await s.gone(a1);
      await s.pass(2);
      expect(s.backend.launched.map(name)).toEqual(["Q"]);
      const line = await s.store.inspectDemand({ limit: 20 });
      expect(
        line.waiting
          .map((w) => [name(w.sessionId), w.long] as const)
          .sort(([x], [y]) => (x < y ? -1 : 1)),
      ).toEqual([
        ["A", true],
        ["L", true],
      ]);

      // The next slot free goes to long work in the line's order: the long
      // work that waited longer first.
      s.backend.running.delete(holder.executionId);
      await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
        executionId: holder.executionId,
        now: new Date(),
      });
      await s.db
        .delete(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, holder.sessionId));
      await s.pass(2);
      expect(s.backend.launched.map(name)).toEqual(["Q", "L"]);
    }, 120_000);
  });

  describe("short work in line is read ahead of long work of its own owner and source", () => {
    const chat = queueSourceKeySchema.parse("chat");

    /** Long sessions first in line, `waitedS` ago, then a short one now. */
    const line = async (longs: number, shortOwner = "agent:a") => {
      const s = await staged();
      const long: string[] = [];
      for (let index = 0; index < longs; index += 1) {
        const id = await longInLine(s, "agent:a");
        await s.db
          .update(turns)
          .set({
            queueSource: chat,
            queueSince: sql`clock_timestamp() - interval '600 seconds'`,
          })
          .where(eq(turns.sessionId, id));
        long.push(id);
      }
      const short = await s.inLine(shortOwner, 0);
      await s.db
        .update(turns)
        .set({ queueSource: chat })
        .where(eq(turns.sessionId, short));
      const name = (id: string) =>
        id === short ? "Q" : `L${long.indexOf(id) + 1}`;
      return { s, name };
    };

    test("one slot, a long session that waited 600 s and a short one: the short session launches", async () => {
      const { s, name } = await line(1);
      await s.pass(1);
      expect(s.backend.launched.map(name)).toEqual(["Q"]);
    }, 120_000);

    test("two slots, two long sessions and a short one: the short session launches", async () => {
      const { s, name } = await line(2);
      await s.pass(2);
      expect(s.backend.launched.map(name)).toEqual(["Q", "L1"]);
    }, 120_000);

    test("one slot, the short session another owner's: it launches", async () => {
      const { s, name } = await line(1, "agent:b");
      await s.pass(1);
      expect(s.backend.launched.map(name)).toEqual(["Q"]);
    }, 120_000);
  });

  const stopped = (worker: { sessionId: string }) => ({
    terminal: {
      status: "interrupted" as const,
      reason: TURN_SLOT_YIELDED_REASON,
      result: null,
      usage: null,
    },
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${worker.sessionId}/0`,
      manifest_sha256: "c".repeat(64),
    },
  });

  test("the turns a pass may ask are those that ran the yield time in the slot of a worker nothing asked to go, each with its turn's owner", async () => {
    const s = await staged();
    const ran = await s.attached("agent:a", { ended: false });
    await s.ranFor(ran.sessionId, YIELD_S);
    const fresh = await s.attached("agent:b", { ended: false });
    await s.ranFor(fresh.sessionId, YIELD_S - 5);
    const going = await s.attached("agent:c", { ended: false });
    await s.ranFor(going.sessionId, YIELD_S + 60);
    await s.db
      .update(workerLaunches)
      .set({ drainRequestedAt: new Date() })
      .where(eq(workerLaunches.executionId, going.executionId));
    await s.attached("agent:d", { ended: true, idle: true });

    const listed = await s.store.runningTurns({
      backend: "local_docker",
      afterSec: YIELD_S,
    });

    expect(listed.map((turn): string => turn.sessionId)).toEqual([
      ran.sessionId,
    ]);
    expect(listed[0]).toMatchObject({
      executionId: ran.executionId,
      owner: "agent:a",
      asked: false,
    });
    expect(listed[0]?.ranMs).toBeGreaterThanOrEqual(YIELD_S * 1_000);
  }, 60_000);

  test("a turn that ran the yield time is asked for another owner's session, its worker reads the ask, and once it ends as slot_yielded its slot goes to that session before the turn that carries on", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.ranFor(a.sessionId, YIELD_S + 1);
    const waiting = await s.inLine("agent:b");

    const asked = await s.pass(1, YIELD);
    expect(asked.yieldsRequested.map((ref) => ref.executionId)).toEqual([
      a.executionId,
    ]);
    expect(s.backend.launched).toEqual([]);
    expect((await s.poll(a, "1")).control).toMatchObject({
      kind: "boundary_stop",
      target_turn_id: "1",
      reason: "yield",
    });
    // Asked and still wanted: the next pass leaves it as it is.
    const again = await s.pass(1, YIELD);
    expect(again.yieldsRequested).toEqual([]);
    expect(again.yieldsWithdrawn).toEqual([]);

    const finalized = await s.gateway.finalize(a.principal, {
      ...a.scope,
      turn_id: "1",
      finalize_key: `${a.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(a),
    });
    expect(finalized.status).toBe("interrupted");
    expect((await s.gateway.nextInput(a.principal, a.scope)).draining).toBe(
      true,
    );
    await s.gone(a);
    await s.pass(1, YIELD);
    // Not back to the session that yielded while another waits.
    expect(s.backend.launched).toEqual([waiting]);

    // The other owner's worker goes in its turn, and the slot comes round:
    // the turn that carries on runs with no person asked.
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, waiting));
    if (!launch) throw new Error("no launch reserved");
    s.backend.running.delete(launch.executionId);
    await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
      executionId: launch.executionId,
      now: new Date(),
    });
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, waiting));
    await s.pass(1, YIELD);
    expect(s.backend.launched).toEqual([waiting, a.sessionId]);
    expect((await s.stateOf(a)).admission).toBe("active");
  }, 60_000);

  test("with every slot taken a turn that waits on a person parks at once for a session in line: its park time is brought forward, the pass over due requests parks it, and the slot it gives back launches that session", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    const requestId = await s.asks(a);
    const parkAt = async () => {
      const [row] = await s.db
        .select({ parkAt: pendingRequests.parkAt })
        .from(pendingRequests)
        .where(eq(pendingRequests.requestId, requestId));
      return row?.parkAt?.getTime() ?? null;
    };
    const fiveMinutesOn = await parkAt();
    // Nobody in line: its park stays five minutes off.
    expect((await s.pass(1)).parksHastened).toEqual([]);
    expect(await parkAt()).toBe(fiveMinutesOn);
    expect(await parkDueRequests(s.db, { limit: 100, dryRun: false })).toEqual(
      [],
    );
    const waiting = await s.inLine("agent:b");

    const pass = await s.pass(1);

    expect(pass.parksHastened.map((ref) => ref.executionId)).toEqual([
      a.executionId,
    ]);
    expect(pass.yieldsRequested).toEqual([]);
    expect(s.backend.launched).toEqual([]);
    expect(await parkAt()).toBeLessThan(fiveMinutesOn ?? 0);
    // Its room is on its way: the next pass asks for nothing more.
    expect((await s.pass(1)).parksHastened).toEqual([]);

    const due = await parkDueRequests(s.db, { limit: 100, dryRun: false });
    expect(due.map(String)).toEqual([a.sessionId]);
    expect((await s.poll(a, "1")).control).toMatchObject({ kind: "park" });
    await s.gone(a);
    const [parked] = await s.db
      .select({
        admission: sessions.admissionState,
        pauseReason: sessions.pauseReason,
      })
      .from(sessions)
      .where(eq(sessions.id, a.sessionId));
    expect(parked).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    await s.pass(1);
    expect(s.backend.launched).toEqual([waiting]);
  }, 60_000);

  test("a yield no longer needed is withdrawn before the turn stops, and its worker is handed no stop", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.ranFor(a.sessionId, YIELD_S + 1);
    const waiting = await s.inLine("agent:b");
    expect((await s.pass(1, YIELD)).yieldsRequested).toHaveLength(1);

    // A second slot: the session that waited launches the cheap way.
    const second = await s.pass(2, YIELD);

    expect(s.backend.launched).toEqual([waiting]);
    expect(second.yieldsWithdrawn.map((ref) => ref.executionId)).toEqual([
      a.executionId,
    ]);
    expect((await s.poll(a, "1")).control).toBeNull();
    const [turn] = await s.db
      .select({
        at: turns.boundaryStopRequestedAt,
        reason: turns.boundaryStopReason,
        status: turns.status,
      })
      .from(turns)
      .where(eq(turns.sessionId, a.sessionId));
    expect(turn).toEqual({ at: null, reason: null, status: "running" });
  }, 60_000);

  test("switched off, a pass asks no turn however long it ran, and lets off one asked before", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.ranFor(a.sessionId, YIELD_S * 4);
    await s.inLine("agent:b");

    expect((await s.pass(1, NO_YIELD)).yieldsRequested).toEqual([]);
    expect((await s.poll(a, "1")).control).toBeNull();

    expect((await s.pass(1, YIELD)).yieldsRequested).toHaveLength(1);
    const off = await s.pass(1, NO_YIELD);
    expect(off.yieldsWithdrawn).toHaveLength(1);
    expect((await s.poll(a, "1")).control).toBeNull();
  }, 60_000);

  test("a turn whose worker declined is not listed again, and nothing is taken back from it", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.ranFor(a.sessionId, YIELD_S + 1);
    await s.inLine("agent:b");
    expect((await s.pass(1, YIELD)).yieldsRequested).toHaveLength(1);
    const [listed] = await s.store.runningTurns({
      backend: "local_docker",
      afterSec: YIELD_S,
    });
    if (!listed) throw new Error("the asked turn is not listed");
    expect(listed.asked).toBe(true);

    // An image that does not know the stop polls: the ask is declined.
    expect((await s.poll(a, "1", false)).control).toBeNull();

    expect(
      await s.store.runningTurns({ backend: "local_docker", afterSec: 0 }),
    ).toEqual([]);
    expect(await s.store.withdrawTurnYield(listed)).toBe(false);
    const next = await s.pass(1, YIELD);
    expect(next.yieldsRequested).toEqual([]);
    expect(next.yieldsWithdrawn).toEqual([]);
  }, 60_000);

  test("ten slots, long turns hold seven and no short session waits: three long turns that yielded and long work that gave no slot up wait for the three free slots, and one pass launches the three first in line, long work in all ten", async () => {
    const s = await staged();
    // Seven long turns hold a slot: 70% of the ten.
    for (let index = 0; index < 7; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
    }
    // Three turns ran past the long-turn time and stopped to give a slot up.
    const yielded: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const a = await s.attached(`agent:y${index}`, { ended: false });
      await s.ranFor(a.sessionId, RAN_LONG_S + 60);
      await s.gateway.finalize(a.principal, {
        ...a.scope,
        turn_id: "1",
        finalize_key: `${a.scope.attempt_id}:1`,
        final_source_sequence: 0,
        ...stopped(a),
      });
      await s.gone(a);
      yielded.push(a.sessionId);
    }
    // Long work that gave no slot up, in line behind them.
    const other = await longInLine(s, "agent:z");

    const line = await s.store.inspectDemand({ limit: 20 });
    expect(line.activeExecutionCount).toBe(7);
    const carries = new Map<string, boolean | undefined>(
      line.waiting.map((waits) => [waits.sessionId, waits.carriesYield]),
    );
    expect(yielded.map((id) => carries.get(id))).toEqual([true, true, true]);
    expect(carries.get(other)).toBeUndefined();

    await s.pass(10);

    // Each its own owner running nothing: the three longest in line launch,
    // and the long work that came last waits for the next slot.
    expect(s.backend.launched).toEqual(yielded);
    expect(
      (await s.store.inspectDemand({ limit: 20 })).activeExecutionCount,
    ).toBe(10);
  }, 120_000);

  test("long work ahead in line takes no slot a turn yielded for a short session: the short session takes it, and no turn is asked again", async () => {
    const s = await staged();
    const longTurns: Awaited<ReturnType<typeof s.attached>>[] = [];
    for (let index = 0; index < 3; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      longTurns.push(open);
    }
    for (let index = 0; index < 7; index += 1) {
      await s.attached(`agent:s${index}`, { ended: false });
    }
    const longWork = await longInLine(s, "agent:z");
    await s.db
      .update(turns)
      .set({
        queueSince: sql`clock_timestamp() - ${HOLD_S + 10} * interval '1 second'`,
      })
      .where(and(eq(turns.sessionId, longWork), eq(turns.status, "queued")));
    const short = await s.inLine("agent:q");
    const line = await s.store.inspectDemand({ limit: 20 });
    // The long work is first in line.
    const inLineFrom = (sessionId: string) => {
      const waits = line.waiting.find((w) => w.sessionId === sessionId);
      if (!waits) throw new Error("not in line");
      return Math.max(waits.since.getTime(), waits.releasedAt?.getTime() ?? 0);
    };
    expect(inLineFrom(longWork)).toBeLessThan(inLineFrom(short));
    expect(line.waiting.find((w) => w.sessionId === longWork)?.long).toBe(true);

    const asking = await s.pass(10, YIELD);
    expect(asking.yieldsRequested).toHaveLength(1);
    const yielder = longTurns.find(
      (turn) => turn.executionId === asking.yieldsRequested[0]?.executionId,
    );
    if (!yielder) throw new Error("the turn asked is none of the long ones");
    await s.gateway.finalize(yielder.principal, {
      ...yielder.scope,
      turn_id: "1",
      finalize_key: `${yielder.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(yielder),
    });
    await s.gone(yielder);

    const given = await s.pass(10, YIELD);
    expect(s.backend.launched).toEqual([short]);
    expect(given.yieldsRequested).toEqual([]);
  }, 120_000);

  test("every slot taken: long work in line asks no turn to yield; a long turn that yields for a short session gives the slot to it, and the next slot free goes to the turn that yielded, ahead of the long work that waited longer", async () => {
    const s = await staged();
    const longTurns: Awaited<ReturnType<typeof s.attached>>[] = [];
    for (let index = 0; index < 7; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      longTurns.push(open);
    }
    for (let index = 0; index < 3; index += 1) {
      await s.attached(`agent:s${index}`, { ended: false });
    }

    // Long work in line: no turn yields for it.
    const held = await longInLine(s, "agent:z");
    const forLongWork = await s.pass(10, YIELD);
    expect(forLongWork.yieldsRequested).toEqual([]);
    expect(s.backend.launched).toEqual([]);

    // A short session of another owner: one long turn is asked for it.
    const person = await s.inLine("agent:p");
    const asked = await s.pass(10, YIELD);
    expect(asked.yieldsRequested).toHaveLength(1);
    const yielder = longTurns.find(
      (worker) => worker.executionId === asked.yieldsRequested[0]?.executionId,
    );
    if (!yielder) throw new Error("the turn asked is none of the long ones");
    await s.gateway.finalize(yielder.principal, {
      ...yielder.scope,
      turn_id: "1",
      finalize_key: `${yielder.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(yielder),
    });
    await s.gone(yielder);

    // Its slot goes to the short session: not to the long work that waited
    // longer, and no other turn is asked for the turn now away.
    const given = await s.pass(10, YIELD);
    expect(s.backend.launched).toEqual([person]);
    expect(given.yieldsRequested).toEqual([]);

    // No slot is free until the short session's worker goes; then it goes
    // to the turn that yielded, and the long work first in line waits on.
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, person));
    if (!launch) throw new Error("no launch reserved");
    s.backend.running.delete(launch.executionId);
    await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
      executionId: launch.executionId,
      now: new Date(),
    });
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, person));
    const back = await s.pass(10, YIELD);
    expect(s.backend.launched).toEqual([person, yielder.sessionId]);
    expect(back.yieldsRequested).toEqual([]);
    const left = await s.store.inspectDemand({ limit: 20 });
    expect(left.waiting.map((waits): string => waits.sessionId)).toEqual([
      held,
    ]);
  }, 120_000);

  test("two slots, one held by a long turn: a turn that yielded waits while a short session in line takes the free slot, and once no short session waits it comes back to the free slot on the next pass", async () => {
    const s = await staged();
    const holds = await s.attached("agent:a", { ended: false });
    await s.openLong(holds.sessionId);
    const yielder = await s.attached("agent:a", { ended: false });
    await s.ranFor(yielder.sessionId, RAN_LONG_S + 60);
    await s.gateway.finalize(yielder.principal, {
      ...yielder.scope,
      turn_id: "1",
      finalize_key: `${yielder.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(yielder),
    });
    await s.gone(yielder);
    const short = await s.inLine("agent:b");

    await s.pass(2);
    expect(s.backend.launched).toEqual([short]);

    // The short session's worker goes: one slot is free, a long turn holds
    // the other as it did, and no one else is in line.
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, short));
    if (!launch) throw new Error("no launch reserved");
    s.backend.running.delete(launch.executionId);
    await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
      executionId: launch.executionId,
      now: new Date(),
    });
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, short));
    const free = await s.store.inspectDemand({ limit: 20 });
    expect(free.activeExecutionCount).toBe(1);
    expect(free.waiting.map((waits): string => waits.sessionId)).toEqual([
      yielder.sessionId,
    ]);

    await s.pass(2);
    expect(s.backend.launched).toEqual([short, yielder.sessionId]);
  }, 120_000);

  type Staged = ReturnType<typeof stage>;
  type Attached = Awaited<ReturnType<Staged["attached"]>>;

  /** The long turn stops for a yield; its session waits to carry it on. */
  async function yieldsSlot(s: Staged, worker: Attached) {
    await s.gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      finalize_key: `${worker.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(worker),
    });
    await s.gone(worker);
  }

  test("a turn carried on whose slot a later launch gave back, as a restore that backed off, keeps no slot for a short session: only a yield's own slot is kept", async () => {
    const s = await staged();
    const open = await s.attached("agent:y", { ended: false });
    await s.ranFor(open.sessionId, YIELD_S + 1);
    await yieldsSlot(s, open);
    const now = new Date();
    const read = async () =>
      (await s.store.inspectDemand({ limit: 20 })).waiting;
    expect(entrustedSeats(await read(), now)).toBe(1);

    const intent = await s.store.reserveLaunch({
      backend: "local_docker",
      image: "sha256:worker",
      now: new Date(),
      queue: TEST_QUEUE,
      resources: RESOURCES,
      sessionId: open.sessionId,
      slotLimit: 10,
    });
    if (intent === null) throw new Error("not reserved");
    await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
      executionId: intent.executionId,
      now: new Date(),
    });
    const [again] = (await read()).filter(
      (waits) => waits.sessionId === open.sessionId,
    );
    expect(again?.carriesYield).toBe(true);
    expect(again?.gaveSlotByYield).toBeUndefined();
    expect(entrustedSeats(await read(), new Date())).toBe(0);
  }, 120_000);

  test("a turn that ran the long-turn time and yielded: carried on as long work, it waits behind a short session that came after it", async () => {
    const s = await staged();
    const open = await s.attached("agent:y", { ended: false });
    await s.ranFor(open.sessionId, SEAT_RULES.longTurnSec + 60);
    await yieldsSlot(s, open);
    const short = await s.inLine("agent:q", 0);
    const [carrier] = (
      await s.store.inspectDemand({ limit: 20 })
    ).waiting.filter((w) => w.sessionId === open.sessionId);
    expect(carrier?.carriesYield).toBe(true);

    await s.pass(1);
    expect(s.backend.launched).toEqual([short]);
  }, 120_000);

  test("a turn that ended before it was let off has nothing taken back", async () => {
    const s = await staged();
    const a = await s.attached("agent:a", { ended: false });
    await s.ranFor(a.sessionId, YIELD_S + 1);
    await s.inLine("agent:b");
    expect((await s.pass(1, YIELD)).yieldsRequested).toHaveLength(1);
    const [listed] = await s.store.runningTurns({
      backend: "local_docker",
      afterSec: YIELD_S,
    });
    if (!listed) throw new Error("the asked turn is not listed");
    await s.gateway.finalize(a.principal, {
      ...a.scope,
      turn_id: "1",
      finalize_key: `${a.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(a),
    });

    expect(await s.store.withdrawTurnYield(listed)).toBe(false);
    const [turn] = await s.db
      .select({ reason: turns.boundaryStopReason, status: turns.status })
      .from(turns)
      .where(and(eq(turns.sessionId, a.sessionId), eq(turns.sequence, 1)));
    expect(turn).toEqual({ reason: "yield", status: "interrupted" });
  }, 60_000);
}

const integration = testDatabaseUrl() ? describe : describe.skip;
const withoutPostgres = testDatabaseUrl() ? () => undefined : describe;

withoutPostgres("a turn's end on PGlite", () => {
  turnEndReturn(async () => {
    const client = await migratedPGlite();
    return {
      db: drizzlePglite(client, { schema }),
      connectForLock: async () => ({
        query: async (text: string) => {
          const result = await client.query<Record<string, unknown>>(text);
          return { rows: result.rows };
        },
        release: () => undefined,
        on: () => undefined,
        off: () => undefined,
      }),
      close: () => client.close(),
    };
  });
});

integration("a turn's end on PostgreSQL", () => {
  const pools: Pool[] = [];
  const openPg = async (): Promise<Opened & { pool: Pool }> => {
    const database = await createTempDatabase({ prefix: "turn_end_it" });
    const pool = new Pool({ connectionString: database.url, max: 8 });
    pools.push(pool);
    return {
      db: drizzleNode(pool, { schema }),
      connectForLock: () => pool.connect(),
      pool,
      close: async () => {
        await pool.end();
        await database.drop();
      },
    };
  };

  turnEndReturn(openPg);

  /** Holds an advisory lock on a connection of its own until released. */
  async function holdLock(
    pool: Pool,
    key = TURN_END_RETURN_LOCK,
  ): Promise<PoolClient> {
    const holder = await pool.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
    return holder;
  }

  /** Transactions waiting for an advisory lock someone else holds. */
  async function lockWaiters(pool: Pool): Promise<number> {
    const { rows } = await pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_locks
       WHERE locktype = 'advisory' AND NOT granted
         AND database = (
           SELECT oid FROM pg_database WHERE datname = current_database()
         )`,
    );
    return rows[0]?.waiting ?? 0;
  }

  async function until(reached: () => Promise<boolean>, what: string) {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await reached()) return;
      await Bun.sleep(25);
    }
    throw new Error(`never reached: ${what}`);
  }

  test("two turn ends at once hand back one slot for one waiting session", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      const a1 = await s.attached("agent:a", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      const b1 = await s.attached("agent:b", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      await s.inLine("agent:new");

      // Both judge with the lock held elsewhere: each would give its slot
      // back, and each waits for the lock before it does.
      const holder = await holdLock(opened.pool);
      const both = Promise.all([s.turnEnd(a1, 2), s.turnEnd(b1, 2)]);
      await until(
        async () => (await lockWaiters(opened.pool)) === 2,
        "both turn ends waiting for the lock",
      );
      await holder.query("ROLLBACK");
      holder.release();

      const answers = await both;
      // One gives its slot back; the other, judged again under the lock,
      // counts that slot as on its way and takes its turn.
      expect(answers.map((a) => a.draining === true).sort()).toEqual([
        false,
        true,
      ]);
      expect(
        answers.filter((a) => a.input?.message === "second input"),
      ).toHaveLength(1);
      const states = [await s.stateOf(a1), await s.stateOf(b1)];
      expect(states.map((state) => state.attempt).sort()).toEqual([
        "draining",
        "running",
      ]);
    } finally {
      await opened.close();
    }
  }, 60_000);

  test("four slots, long turns hold three: two reservations of long work at once take the one slot left once, and no slot is given twice", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      for (let index = 0; index < 3; index += 1) {
        const open = await s.attached(`agent:l${index}`, { ended: false });
        await s.openLong(open.sessionId);
      }
      const waiting = [
        await longInLine(s, "agent:a"),
        await longInLine(s, "agent:b"),
      ];
      const reserve = (sessionId: string) =>
        s.store.reserveLaunch({
          backend: "local_docker",
          image: "sha256:worker",
          now: new Date(),
          queue: TEST_QUEUE,
          resources: RESOURCES,
          sessionId,
          slotLimit: 4,
        });

      // Both wait for the reservation lock held elsewhere: slots counted
      // before the lock would read one free, twice.
      const holder = await holdLock(opened.pool, "executions:reserve_launch");
      const both = Promise.all(waiting.map(reserve));
      await until(
        async () => (await lockWaiters(opened.pool)) === 2,
        "both reservations waiting for the lock",
      );
      await holder.query("ROLLBACK");
      holder.release();

      // The second, counting under the lock, reads the first one's slot.
      const reserved = (await both).filter((intent) => intent !== null);
      expect(reserved).toHaveLength(1);
      const held = await opened.db
        .select({ sessionId: workerLaunches.sessionId })
        .from(workerLaunches)
        .where(isNull(workerLaunches.slotReleasedAt));
      // Long work in all four slots, each session in one.
      expect(held).toHaveLength(4);
      expect(new Set(held.map((row) => row.sessionId)).size).toBe(4);
      expect(
        held.filter((row) => waiting.includes(row.sessionId ?? "")),
      ).toHaveLength(1);
    } finally {
      await opened.close();
    }
  }, 60_000);

  test("a turn's end that keeps its slot takes no lock; one that gives it back takes it after the session's", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      const keeps = await s.attached("agent:a", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      const holder = await holdLock(opened.pool);
      // No one in line: the turn is handed over while the lock is held.
      const kept = await s.turnEnd(keeps, 2);
      expect(kept.input?.message).toBe("second input");
      expect(await lockWaiters(opened.pool)).toBe(0);

      const gives = await s.attached("agent:b", {
        ended: true,
        heldS: HOLD_S + 1,
      });
      await s.inLine("agent:new");
      const pending = s.turnEnd(gives, 2);
      await until(
        async () => (await lockWaiters(opened.pool)) === 1,
        "the turn end waiting for the lock",
      );
      // It waits holding its session's row: the session lock came first.
      const { rows } = await opened.pool.query(
        "SELECT id FROM sessions WHERE id = $1 FOR UPDATE SKIP LOCKED",
        [gives.sessionId],
      );
      expect(rows).toEqual([]);
      await holder.query("ROLLBACK");
      holder.release();
      expect((await pending).draining).toBe(true);
    } finally {
      await opened.close();
    }
  }, 60_000);
});
