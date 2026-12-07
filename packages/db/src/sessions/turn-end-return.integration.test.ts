import { afterEach, describe, expect, test } from "bun:test";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  entrustedSeats,
  type LaunchIntent,
  type LongWorkSettings,
  longShare,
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
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzle as drizzleNode } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { Pool, type PoolClient } from "pg";
import {
  createPostgresSchedulerStore,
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
import { TEST_QUEUE } from "../testing/launches.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresWorkerPendingStore } from "./pending-control.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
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
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const BUDGET = { costUsd: 1_000, tokens: null };
const HOLD_S = SEAT_RULES.slotHoldSec;
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };
const NO_LOGS = { error: () => {}, info: () => {}, warn: () => {} };
const YIELD_S = SEAT_RULES.turnYieldAfterSec;
const YIELD: TurnYieldSettings = {
  enabled: true,
  afterSec: YIELD_S,
  holdSec: HOLD_S,
};
const NO_YIELD: TurnYieldSettings = { ...YIELD, enabled: false };

/** A provider that already runs what the test launched, and records the rest. */
class RunningBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly running = new Map<string, ManagedExecution>();
  readonly launched: string[] = [];

  runs(executionId: string, sessionId: string) {
    this.running.set(executionId, {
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
    return { ...worker, caller: principal };
  }

  /** A session in line with its first turn queued, for `waitedS` seconds. */
  async function inLine(who: string, waitedS = 1) {
    const { sessionId } = await newPartitionedSession(db, "turn-end");
    await ownedBy(sessionId, who);
    await db
      .update(turns)
      .set({
        queueSince: sql`clock_timestamp() - ${waitedS} * interval '1 second'`,
      })
      .where(eq(turns.sessionId, sessionId));
    return sessionId;
  }

  const seats = (slotLimit: number): SeatSettings => ({
    slotLimit,
    ownerSharePercent: SEAT_RULES.ownerSharePercent,
    slotHoldSec: SEAT_RULES.slotHoldSec,
    longSharePercent: SEAT_RULES.longSharePercent,
    longTurnSec: SEAT_RULES.longTurnSec,
    longSessionSec: SEAT_RULES.longSessionSec,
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

  /** The session's finished turns ran past the long-session time today. */
  async function ranLong(sessionId: string) {
    await db
      .update(turns)
      .set({
        startedAt: sql`clock_timestamp() - ${SEAT_RULES.longSessionSec + 60} * interval '1 second'`,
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
  const pass = (
    slotLimit: number,
    turnYield: TurnYieldSettings = NO_YIELD,
    longWork: LongWorkSettings = SEAT_RULES,
  ) =>
    runScheduler({
      backend,
      image: "sha256:worker",
      logger: NO_LOGS,
      resources: RESOURCES,
      slotLimit,
      store,
      turnYield: async () => turnYield,
      longWork,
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
 * A session in line whose turns ran past the long-session time today. Its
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

  test("with a slot free for everyone ahead the next turn is handed over", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.inLine("agent:b");
    const answer = await s.turnEnd(a1, 2);
    expect(answer.input?.message).toBe("second input");
    expect((await s.stateOf(a1)).attempt).toBe("running");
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

  test("a turn running past the long-turn time counts in the long share and is not cut; a session past its day's run time is long work in line", async () => {
    const s = await staged();
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);
    const long = await longInLine(s);
    const short = await s.inLine("agent:d");

    const facts = await s.store.inspectDemand({ limit: 10 });
    expect(facts.longRunning).toBe(1);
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

  // Two slots and half of them long work's: one long slot fills the share.
  const LONG_HALF = { longSharePercent: 50 };

  test("a long session that held its slot the hold time hands it back at its turn's end to the long work the long share holds back", async () => {
    const s = await staged();
    const waiting = await longInLine(s);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    await s.ranLong(a1.sessionId);
    await s.attached("agent:c", { ended: false });

    expect((await s.turnEnd(a1, 2, LONG_HALF)).draining).toBe(true);
    await s.gone(a1);
    await s.pass(2);
    expect(s.backend.launched).toContain(waiting);
  }, 60_000);

  test("a long session whose next turn a person sent keeps its slot at its turn's end when only long work the long share holds back waits", async () => {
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

    const answer = await s.turnEnd(a1, 2, LONG_HALF);
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("a short session keeps its slot when only long work the long share holds back waits", async () => {
    const s = await staged();
    await longInLine(s);
    const a1 = await s.attached("agent:a", { ended: true, heldS: HOLD_S + 1 });
    const open = await s.attached("agent:c", { ended: false });
    await s.openLong(open.sessionId);

    const answer = await s.turnEnd(a1, 2, LONG_HALF);
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("the long share is checked again under the reservation lock", async () => {
    const s = await staged();
    const waiting = await s.inLine("agent:w");
    const open = await s.attached("agent:c", { ended: false });
    expect((await s.store.inspectDemand({ limit: 10 })).longRunning).toBe(0);
    // Between the read and the reservation the open turn grows long.
    await s.openLong(open.sessionId);
    const reserve = (slots: number) =>
      s.store.reserveLaunch({
        backend: "local_docker",
        image: "sha256:worker",
        now: new Date(),
        queue: TEST_QUEUE,
        resources: RESOURCES,
        sessionId: waiting,
        slotLimit: 10,
        long: {
          turnSec: SEAT_RULES.longTurnSec,
          sessionSec: SEAT_RULES.longSessionSec,
          slots,
        },
      });
    expect(await reserve(1)).toBeNull();
    expect(await reserve(2)).not.toBeNull();
  }, 60_000);

  test("a turn open the long-turn time holds its slot as long work and one open less does not; a session whose turns ran exactly the long-session time is long work and one a second short is not", async () => {
    const s = await staged();
    const open = await s.attached("agent:c", { ended: false });
    const longRunning = async () =>
      (await s.store.inspectDemand({ limit: 10 })).longRunning;
    await s.ranFor(open.sessionId, SEAT_RULES.longTurnSec - 2);
    expect(await longRunning()).toBe(0);
    await s.ranFor(open.sessionId, SEAT_RULES.longTurnSec);
    expect(await longRunning()).toBe(1);

    /** A waiting session whose one finished turn ran `seconds`, to the ms. */
    const ranExactly = async (who: string, seconds: number) => {
      const worker = await s.attached(who, { ended: true });
      const endedAt = new Date(Date.now() - 60_000);
      await s.db
        .update(turns)
        .set({
          startedAt: new Date(endedAt.getTime() - seconds * 1_000),
          endedAt,
        })
        .where(
          and(
            eq(turns.sessionId, worker.sessionId),
            eq(turns.status, "completed"),
          ),
        );
      await s.gone(worker);
      return worker.sessionId;
    };
    const exact = await ranExactly("agent:e", SEAT_RULES.longSessionSec);
    const short = await ranExactly("agent:f", SEAT_RULES.longSessionSec - 1);
    const read = new Map<string, boolean>(
      (await s.store.inspectDemand({ limit: 10 })).waiting.map((w) => [
        w.sessionId,
        w.long,
      ]),
    );
    expect(read.get(exact)).toBe(true);
    expect(read.get(short)).toBe(false);
  }, 60_000);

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

  test("ten slots and a long share of seven: three long turns that yielded come back to free slots though the share is full, and the long work counted is seven before and after", async () => {
    const s = await staged();
    expect(longShare(10)).toBe(7);
    // Four long turns hold a slot.
    for (let index = 0; index < 4; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
    }
    // Three turns ran the long-session time and stopped to give a slot up.
    const yielded: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const a = await s.attached(`agent:y${index}`, { ended: false });
      await s.ranFor(a.sessionId, SEAT_RULES.longSessionSec + 60);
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
    // Long work that gave no slot up waits for the share as before.
    const other = await longInLine(s, "agent:z");

    // Away, each still fills its place in the share: seven, as before.
    const line = await s.store.inspectDemand({ limit: 20 });
    expect(line.longRunning).toBe(7);
    const carries = new Map<string, boolean | undefined>(
      line.waiting.map((waits) => [waits.sessionId, waits.carriesYield]),
    );
    expect(yielded.map((id) => carries.get(id))).toEqual([true, true, true]);
    expect(carries.get(other)).toBeUndefined();

    await s.pass(10);

    // Six slots were free: three go to the turns coming back, and the long
    // work that gave no slot up still waits for the share.
    expect([...s.backend.launched].sort()).toEqual([...yielded].sort());
    expect((await s.store.inspectDemand({ limit: 20 })).longRunning).toBe(7);
  }, 120_000);

  /**
   * Ten slots, long share seven, long work as `long` says. Seven long turns
   * hold a slot, and three turns that ran `ranS` yielded and wait to carry
   * on. One long turn ends; then two passes, the worker of what came back
   * takes its turn, and one more pass. What came back, the long work
   * counted after, and once the turn that carries on has ended.
   */
  async function oneLongSlotFreed(long: LongWorkSettings, ranS: number) {
    const s = await staged();
    expect(longShare(10, long.longSharePercent)).toBe(7);
    const longTurns: Awaited<ReturnType<typeof s.attached>>[] = [];
    for (let index = 0; index < 7; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
      longTurns.push(open);
    }
    const yielded: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const a = await s.attached(`agent:y${index}`, { ended: false });
      await s.ranFor(a.sessionId, ranS);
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
    const demand = () =>
      s.store.inspectDemand({
        limit: 20,
        longWork: {
          turnSec: long.longTurnSec,
          sessionSec: long.longSessionSec,
        },
      });
    const before = await demand();
    expect(before.longHeld).toBe(7);
    expect(before.longRunning).toBe(10);

    const [ended] = longTurns;
    if (!ended) throw new Error("no long turn");
    await s.gone(ended);
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, ended.sessionId));
    await s.pass(10, NO_YIELD, long);
    await s.pass(10, NO_YIELD, long);
    // The worker takes the turn that carries on: it starts anew.
    await s.db
      .update(turns)
      .set({ status: "running", startedAt: sql`clock_timestamp()` })
      .where(
        and(
          inArray(turns.sessionId, [...s.backend.launched]),
          eq(turns.status, "queued"),
        ),
      );
    await s.pass(10, NO_YIELD, long);
    const after = await demand();
    await s.db
      .update(turns)
      .set({ status: "completed", endedAt: sql`clock_timestamp()` })
      .where(
        and(
          inArray(turns.sessionId, [...s.backend.launched]),
          eq(turns.status, "running"),
        ),
      );
    const carriedOn = await demand();
    return { launched: [...s.backend.launched], yielded, after, carriedOn };
  }

  test("with the yield time shorter than the long-turn time, a long slot freed takes back one turn that yielded, not three: a turn carried back holds its slot as long work until it ends, and long work holds seven of ten slots", async () => {
    const long = {
      longSharePercent: SEAT_RULES.longSharePercent,
      longTurnSec: 120,
      longSessionSec: SEAT_RULES.longSessionSec,
    };
    // Asked at a yield time of 60 seconds, each ran the long-turn time
    // before it stopped: long work, though its session ran far less than
    // the long-session time, and so does the turn that carries it on.
    const { launched, yielded, after, carriedOn } = await oneLongSlotFreed(
      long,
      130,
    );
    expect(launched).toHaveLength(1);
    expect(yielded).toEqual(expect.arrayContaining(launched));
    expect(after.longHeld).toBe(7);
    expect(after.longRunning).toBe(9);
    // Ended, the turn no longer holds its slot as long work.
    expect(carriedOn.longHeld).toBe(6);
  }, 120_000);

  test("at the defaults, the yield time no shorter than the long-session time, a long slot freed takes back one turn that yielded as before: the session ran long, and long work holds seven of ten slots", async () => {
    expect(SEAT_RULES.turnYieldAfterSec).toBe(SEAT_RULES.longSessionSec);
    const { launched, yielded, after, carriedOn } = await oneLongSlotFreed(
      SEAT_RULES,
      SEAT_RULES.turnYieldAfterSec + 60,
    );
    expect(launched).toHaveLength(1);
    expect(yielded).toEqual(expect.arrayContaining(launched));
    expect(after.longHeld).toBe(7);
    expect(after.longRunning).toBe(9);
    // The session ran long, the turn that carries on ended or not.
    expect(carriedOn.longHeld).toBe(7);
  }, 120_000);

  test("a slot whose first turn a person sent, with the turn that carries on a long yield queued behind it, is long work: the long work counted and held is one", async () => {
    const s = await staged();
    const a = await s.attached("agent:p", { ended: false });
    // A person writes while the long turn runs; then it yields, and the turn
    // that carries it on is queued behind the person's.
    const appended = await createPostgresSessionUnitOfWork(
      s.db,
    ).appendInputAtomic({
      principal: a.caller,
      sessionId: a.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message: "a person writes",
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
    await s.db
      .update(turns)
      .set({ sentByPerson: true })
      .where(and(eq(turns.sessionId, a.sessionId), eq(turns.sequence, 2)));
    await s.ranFor(a.sessionId, SEAT_RULES.longSessionSec + 60);
    await s.gateway.finalize(a.principal, {
      ...a.scope,
      turn_id: "1",
      finalize_key: `${a.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(a),
    });
    await s.gone(a);
    const away = await s.store.inspectDemand({ limit: 20 });
    expect(away.longRunning).toBe(1);
    expect(away.longHeld).toBe(0);

    await s.pass(10);
    expect(s.backend.launched).toEqual([a.sessionId]);
    // The worker takes the person's turn, which runs before the one that
    // carries on: the session ran long, yet a person's turn runs first.
    await s.db
      .update(turns)
      .set({ status: "running", startedAt: sql`clock_timestamp()` })
      .where(and(eq(turns.sessionId, a.sessionId), eq(turns.sequence, 2)));
    const order = await s.db
      .select({ sequence: turns.sequence, status: turns.status })
      .from(turns)
      .where(eq(turns.sessionId, a.sessionId))
      .orderBy(turns.sequence);
    expect(order).toEqual([
      { sequence: 1, status: "interrupted" },
      { sequence: 2, status: "running" },
      { sequence: 3, status: "queued" },
    ]);
    const held = await s.store.inspectDemand({ limit: 20 });
    expect(held.longRunning).toBe(1);
    expect(held.longHeld).toBe(1);
  }, 60_000);

  test("with room in the long share, long work ahead in line takes no slot a turn yielded for a short session: the short session takes it, and no turn is asked again", async () => {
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
    const short = await s.inLine("agent:q", 0);
    const line = await s.store.inspectDemand({ limit: 20 });
    // Three long slots held of seven, and the long work first in line.
    expect(line.longHeld).toBe(3);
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

  test("every slot taken and the long share full: long work the share holds back asks no turn to yield; a long turn that yields for a short session gives the slot to it, comes back once a slot is free though the share is full, and the long work counted stays seven", async () => {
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
    const longRunning = async () =>
      (await s.store.inspectDemand({ limit: 20 })).longRunning;
    expect(await longRunning()).toBe(longShare(10));

    // Long work in line, held back by the full share: no turn yields for it.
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
    // Away, the turn still fills its place in the share.
    expect(await longRunning()).toBe(longShare(10));

    // Its slot goes to the short session: not to the long work that waited
    // longer, and no other turn is asked for the turn now away.
    const given = await s.pass(10, YIELD);
    expect(s.backend.launched).toEqual([person]);
    expect(given.yieldsRequested).toEqual([]);

    // No slot was free until the short session's worker goes; then the
    // turn comes back, though the share is as full as it was.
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
    expect(s.backend.launched).not.toContain(held);
    expect(back.yieldsRequested).toEqual([]);
    expect(await longRunning()).toBe(longShare(10));
  }, 120_000);

  /**
   * Ten slots, long share seven. A long turn yields; while it is out of
   * line (`out`) it is not counted, and new long work takes the long slot it
   * left. Then it is back in line (`back`), long work holding seven and
   * other long work in line with it.
   */
  async function backAfterItsPlaceWasTaken(
    out: Partial<typeof sessions.$inferInsert>,
    back: Partial<typeof sessions.$inferInsert>,
  ) {
    const s = await staged();
    expect(longShare(10)).toBe(7);
    const longTurns: Awaited<ReturnType<typeof s.attached>>[] = [];
    for (let index = 0; index < 6; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
      longTurns.push(open);
    }
    const shortTurns: Awaited<ReturnType<typeof s.attached>>[] = [];
    for (let index = 0; index < 3; index += 1) {
      shortTurns.push(await s.attached(`agent:s${index}`, { ended: false }));
    }
    const yielder = await s.attached("agent:y", { ended: false });
    await s.ranFor(yielder.sessionId, SEAT_RULES.longSessionSec + 60);
    const longRunning = async () =>
      (await s.store.inspectDemand({ limit: 20 })).longRunning;
    expect(await longRunning()).toBe(7);

    await s.gateway.finalize(yielder.principal, {
      ...yielder.scope,
      turn_id: "1",
      finalize_key: `${yielder.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(yielder),
    });
    await s.gone(yielder);
    expect(await longRunning()).toBe(7);

    const setYielder = (values: Partial<typeof sessions.$inferInsert>) =>
      s.db
        .update(sessions)
        .set(values)
        .where(eq(sessions.id, yielder.sessionId));
    await setYielder(out);
    expect(await longRunning()).toBe(6);
    const fresh = await longInLine(s, "agent:z");
    await s.pass(10);
    expect(s.backend.launched).toEqual([fresh]);
    // More long work comes, and waits for the share.
    await longInLine(s, "agent:w");

    await setYielder(back);
    // Six held, the long work that took the slot and the turn back in line.
    expect(await longRunning()).toBe(8);

    /** The worker goes, and its session waits for nothing. */
    const leaves = async (worker: (typeof longTurns)[number]) => {
      await s.gone(worker);
      await s.db
        .delete(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, worker.sessionId));
    };
    // A short session's slot is free: behind other work in line, the turn
    // back in line waits for a long slot, as any long work would.
    const [short] = shortTurns;
    if (!short) throw new Error("no short turn");
    await leaves(short);
    await s.pass(10);
    expect(s.backend.launched).toEqual([fresh]);
    expect(await longRunning()).toBe(8);

    // A long turn ends: the long slot it leaves goes to the turn back in
    // line, and long work holds seven.
    const [long] = longTurns;
    if (!long) throw new Error("no long turn");
    await leaves(long);
    await s.pass(10);
    expect(s.backend.launched).toEqual([fresh, yielder.sessionId]);
    expect(await longRunning()).toBe(7);
  }

  test("a long turn that yielded and waited out a restore backoff while new long work took its long slot waits for a long slot when it is back with other long work in line: long work never holds more than seven of ten slots", async () => {
    await backAfterItsPlaceWasTaken(
      { restoreRetryAt: new Date(Date.now() + 60 * 60 * 1_000) },
      { restoreRetryAt: null },
    );
  }, 120_000);

  test("a long turn that yielded and was paused while new long work took its long slot waits for a long slot once it is resumed with other long work in line: long work never holds more than seven of ten slots", async () => {
    await backAfterItsPlaceWasTaken(
      { admissionState: "paused" },
      { admissionState: "resuming" },
    );
  }, 120_000);

  test("a long turn that yielded and ran past its budget while new long work took its long slot waits for a long slot once the budget lets it run with other long work in line: long work never holds more than seven of ten slots", async () => {
    await backAfterItsPlaceWasTaken(
      { costUsd: BUDGET.costUsd },
      { costUsd: 0 },
    );
  }, 120_000);

  test("two slots and a long share of one that a long turn holds: a turn that yielded waits while a short session in line takes the free slot, and with no one else in line it comes back to the free slot on the next pass", async () => {
    const s = await staged();
    const long = { ...SEAT_RULES, longSharePercent: 1 };
    expect(longShare(2, long.longSharePercent)).toBe(1);
    const holds = await s.attached("agent:a", { ended: false });
    await s.openLong(holds.sessionId);
    const yielder = await s.attached("agent:a", { ended: false });
    await s.ranFor(yielder.sessionId, SEAT_RULES.longSessionSec + 60);
    await s.gateway.finalize(yielder.principal, {
      ...yielder.scope,
      turn_id: "1",
      finalize_key: `${yielder.scope.attempt_id}:1`,
      final_source_sequence: 0,
      ...stopped(yielder),
    });
    await s.gone(yielder);
    const short = await s.inLine("agent:b");
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([2, 1]);

    await s.pass(2, NO_YIELD, long);
    expect(s.backend.launched).toEqual([short]);

    // The short session's worker goes: one slot is free, the long share is
    // as full as it was, and no one else is in line.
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
    expect([free.activeExecutionCount, free.longHeld]).toEqual([1, 1]);
    expect(free.waiting.map((waits): string => waits.sessionId)).toEqual([
      yielder.sessionId,
    ]);

    await s.pass(2, NO_YIELD, long);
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

  /** The session's worker, if it has one, goes; it waits for nothing. */
  async function leaves(s: Staged, sessionId: string) {
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(
        and(
          eq(workerLaunches.sessionId, sessionId),
          isNull(workerLaunches.slotReleasedAt),
        ),
      );
    if (launch !== undefined) {
      s.backend.running.delete(launch.executionId);
      await createPostgresWorkerUnitOfWork(s.db).confirmExecutionGoneAtomic({
        executionId: launch.executionId,
        now: new Date(),
      });
    }
    await s.db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, sessionId));
  }

  /** Held slots that are long work, as a pass reads them. */
  const longHeld = async (s: Staged) =>
    (await s.store.inspectDemand({ limit: 20 })).longHeld;

  /**
   * One short session of a new owner arrives per round: every turn asked is
   * stopped, and the next pass hands the slots out. Long work never holds
   * more than seven of ten slots. Each short session waited longer than any
   * turn here yielded, so it is ahead in line of every turn carried on: a
   * turn carried on ahead of it would take the slot asked for it, and the
   * pass would ask another turn for it.
   */
  async function shortWorkAsks(
    s: Staged,
    rounds: number,
    longTurns: Attached[],
    carriers: string[],
  ) {
    const persons: string[] = [];
    let asked = 0;
    for (let round = 0; round < rounds; round += 1) {
      persons.push(await s.inLine(`agent:q${round}`, 600));
      const pass = await s.pass(10, YIELD);
      for (const request of pass.yieldsRequested) {
        const worker = longTurns.find(
          (turn) => turn.executionId === request.executionId,
        );
        if (worker === undefined) throw new Error("asked a turn not long");
        await yieldsSlot(s, worker);
        longTurns.splice(longTurns.indexOf(worker), 1);
        carriers.push(worker.sessionId);
        asked += 1;
      }
      await s.pass(10, YIELD);
      expect(await longHeld(s)).toBeLessThanOrEqual(longShare(10));
    }
    return { persons, asked };
  }

  /** Once short work is done, long work holds seven and one waits. */
  async function shortWorkDone(
    s: Staged,
    shortWork: string[],
    carriers: string[],
  ) {
    for (const sessionId of shortWork) await leaves(s, sessionId);
    await s.pass(10);
    expect(await longHeld(s)).toBe(longShare(10));
    const waiting = carriers.filter((id) => !s.backend.launched.includes(id));
    expect(waiting).toHaveLength(1);
    return waiting;
  }

  test("back over the long share, then short sessions ask the long turns held to yield one by one: once short work is done long work holds seven, and the turn left waiting comes back when a long slot is free", async () => {
    const s = await staged();
    // A long turn yields and is paused; new long work takes its long slot.
    const first = await s.attached("agent:y", { ended: false });
    await s.ranFor(first.sessionId, YIELD_S + 1);
    await yieldsSlot(s, first);
    const setFirst = (values: Partial<typeof sessions.$inferInsert>) =>
      s.db.update(sessions).set(values).where(eq(sessions.id, first.sessionId));
    await setFirst({ admissionState: "paused" });
    const longTurns: Attached[] = [];
    for (let index = 0; index < 6; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      longTurns.push(open);
    }
    const shortTurns: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const open = await s.attached(`agent:s${index}`, { ended: false });
      shortTurns.push(open.sessionId);
    }
    const fresh = await longInLine(s, "agent:z");
    await s.pass(10);
    expect(s.backend.launched).toEqual([fresh]);
    await setFirst({ admissionState: "resuming" });
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([8, 7]);

    const carriers = [first.sessionId];
    const { persons, asked } = await shortWorkAsks(s, 6, longTurns, carriers);
    // Over the share as it is, short work still has turns asked for it.
    expect(asked).toBe(6);
    expect(longTurns).toEqual([]);

    const [last] = await shortWorkDone(
      s,
      [...shortTurns, ...persons],
      carriers,
    );
    if (last === undefined) throw new Error("none left waiting");
    await leaves(s, fresh);
    await s.pass(10);
    expect(carriers.every((id) => s.backend.launched.includes(id))).toBe(true);
    expect(await longHeld(s)).toBe(longShare(10));
  }, 300_000);

  test("no one leaves the line: with every long turn held asked to yield, eight in all, once short work is done long work holds seven, and the eighth comes back when a long slot is free", async () => {
    const s = await staged();
    // Seven long turns, and one of a short session that ran long too.
    const longTurns: Attached[] = [];
    for (let index = 0; index < 8; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      longTurns.push(open);
    }
    const shortTurns: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const open = await s.attached(`agent:s${index}`, { ended: false });
      shortTurns.push(open.sessionId);
    }
    expect(await longHeld(s)).toBe(8);

    const carriers: string[] = [];
    const { persons } = await shortWorkAsks(s, 8, longTurns, carriers);
    expect(longTurns).toEqual([]);
    expect(carriers).toHaveLength(8);

    const [last] = await shortWorkDone(
      s,
      [...shortTurns, ...persons],
      carriers,
    );
    const back = carriers.find(
      (id) => id !== last && s.backend.launched.includes(id),
    );
    if (back === undefined) throw new Error("none came back");
    await leaves(s, back);
    await s.pass(10);
    expect(carriers.every((id) => s.backend.launched.includes(id))).toBe(true);
    expect(await longHeld(s)).toBe(longShare(10));
  }, 300_000);

  test("two back over the long share at once: no long slot is free while long work holds seven, and as each long slot comes free the one first in line comes back", async () => {
    const s = await staged();
    const carriers: string[] = [];
    for (const who of ["agent:y0", "agent:y1"]) {
      const open = await s.attached(who, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      await yieldsSlot(s, open);
      await s.db
        .update(sessions)
        .set({ admissionState: "paused" })
        .where(eq(sessions.id, open.sessionId));
      carriers.push(open.sessionId);
    }
    const longTurns: Attached[] = [];
    for (let index = 0; index < 7; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
      longTurns.push(open);
    }
    await s.attached("agent:s", { ended: false });
    await s.db
      .update(sessions)
      .set({ admissionState: "resuming" })
      .where(inArray(sessions.id, carriers));
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([9, 7]);

    // Two slots free, none of them long.
    await s.pass(10);
    expect(s.backend.launched).toEqual([]);

    const [firstOut, secondOut] = longTurns;
    if (firstOut === undefined || secondOut === undefined) {
      throw new Error("no long turns");
    }
    await leaves(s, firstOut.sessionId);
    await s.pass(10);
    expect(s.backend.launched).toEqual(carriers.slice(0, 1));
    expect(await longHeld(s)).toBe(longShare(10));

    await leaves(s, secondOut.sessionId);
    await s.pass(10);
    expect(s.backend.launched).toEqual(carriers);
    expect(await longHeld(s)).toBe(longShare(10));
  }, 120_000);

  test("under the reservation lock a turn that yielded is judged by the long slots held and the turns that yielded ahead of it in line: with one long slot left and a short session in line the first in line is reserved it and the second is not until another comes free", async () => {
    const s = await staged();
    // In line throughout: the second is never the only one waiting.
    await s.inLine("agent:q");
    const carriers: string[] = [];
    for (const who of ["agent:y0", "agent:y1"]) {
      const open = await s.attached(who, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      await yieldsSlot(s, open);
      carriers.push(open.sessionId);
    }
    const longTurns: Attached[] = [];
    for (let index = 0; index < 6; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.openLong(open.sessionId);
      longTurns.push(open);
    }
    const reserve = (sessionId: string | undefined) =>
      s.store.reserveLaunch({
        backend: "local_docker",
        image: "sha256:worker",
        now: new Date(),
        queue: TEST_QUEUE,
        resources: RESOURCES,
        sessionId: sessionId ?? "",
        slotLimit: 10,
        long: {
          turnSec: SEAT_RULES.longTurnSec,
          sessionSec: SEAT_RULES.longSessionSec,
          slots: longShare(10),
        },
      });
    const [first, second] = carriers;
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([8, 6]);

    expect(await reserve(second)).toBeNull();
    expect(await reserve(first)).not.toBeNull();
    expect(await reserve(second)).toBeNull();
    const [out] = longTurns;
    if (out === undefined) throw new Error("no long turn");
    await leaves(s, out.sessionId);
    expect(await reserve(second)).not.toBeNull();
  }, 120_000);

  /** The session gave its slot back a minute ago: past the entrust time. */
  async function releasedLongAgo(s: Staged, sessionId: string) {
    await s.db
      .update(workerLaunches)
      .set({ slotReleasedAt: sql`clock_timestamp() - interval '60 seconds'` })
      .where(
        and(
          eq(workerLaunches.sessionId, sessionId),
          sql`${workerLaunches.slotReleasedAt} IS NOT NULL`,
        ),
      );
  }

  /**
   * Ten slots, long work holding seven of them, three short turns, and one
   * long turn `back` over the share: it yielded a minute ago and was paused
   * while new long work took its long slot. Every short session that comes
   * is behind it in line.
   */
  async function backOverTheShare(s: Staged) {
    const back = await s.attached("agent:y", { ended: false });
    await s.ranFor(back.sessionId, YIELD_S + 1);
    await yieldsSlot(s, back);
    await releasedLongAgo(s, back.sessionId);
    const setBack = (values: Partial<typeof sessions.$inferInsert>) =>
      s.db.update(sessions).set(values).where(eq(sessions.id, back.sessionId));
    await setBack({ admissionState: "paused" });
    const longTurns: Attached[] = [];
    for (let index = 0; index < 6; index += 1) {
      const open = await s.attached(`agent:l${index}`, { ended: false });
      await s.ranFor(open.sessionId, YIELD_S + 1);
      longTurns.push(open);
    }
    for (let index = 0; index < 3; index += 1) {
      await s.attached(`agent:s${index}`, { ended: false });
    }
    const fresh = await longInLine(s, "agent:z");
    await s.pass(10);
    expect(s.backend.launched).toEqual([fresh]);
    await setBack({ admissionState: "resuming" });
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([8, 7]);
    return { back: back.sessionId, longTurns };
  }

  /**
   * One round: a short session of a new owner comes, one long turn is asked
   * for it and yields, and the next pass gives the slot to that session
   * alone. The turn that yielded gave its slot back a minute before the
   * next round, as rounds minutes apart do.
   */
  async function shortSessionComes(
    s: Staged,
    round: number,
    longTurns: Attached[],
  ) {
    const person = await s.inLine(`agent:q${round}`, 0);
    const asking = await s.pass(10, YIELD);
    expect(asking.yieldsRequested).toHaveLength(1);
    const worker = longTurns.find(
      (turn) => turn.executionId === asking.yieldsRequested[0]?.executionId,
    );
    if (worker === undefined) throw new Error("asked a turn not long");
    longTurns.splice(longTurns.indexOf(worker), 1);
    await yieldsSlot(s, worker);
    const before = s.backend.launched.length;
    const given = await s.pass(10, YIELD);
    expect(s.backend.launched.slice(before)).toEqual([person]);
    expect(given.yieldsRequested).toEqual([]);
    expect(await longHeld(s)).toBeLessThanOrEqual(longShare(10));
    await releasedLongAgo(s, worker.sessionId);
    return { person, yielded: worker.sessionId };
  }

  test("a turn back over the long share ahead in line of each short session that comes and goes takes no slot yielded for one: one yield a round, and a turn carried back only into a slot short work left", async () => {
    const s = await staged();
    const { back, longTurns } = await backOverTheShare(s);
    const carriers = [back];
    for (let round = 0; round < 3; round += 1) {
      const { person, yielded } = await shortSessionComes(s, round, longTurns);
      carriers.push(yielded);
      await leaves(s, person);
      // Minutes on, the slot short work left goes to the turn carried back
      // first in line, and long work holds seven again.
      const before = s.backend.launched.length;
      const after = await s.pass(10, YIELD);
      expect(after.yieldsRequested).toEqual([]);
      expect(s.backend.launched.slice(before)).toEqual(
        carriers.slice(round, round + 1),
      );
      expect(await longHeld(s)).toBe(longShare(10));
    }
  }, 300_000);

  test("a turn back over the long share ahead in line of each short session that comes and stays takes no slot yielded for one: one yield a round", async () => {
    const s = await staged();
    const { back, longTurns } = await backOverTheShare(s);
    for (let round = 0; round < 3; round += 1) {
      await shortSessionComes(s, round, longTurns);
    }
    expect(s.backend.launched).not.toContain(back);
  }, 300_000);

  test("a short session asked for that leaves before the turn yields: the next short session takes the slot, and with none the turn that yielded keeps it; a turn back over the share takes it neither time", async () => {
    const s = await staged();
    const { back, longTurns } = await backOverTheShare(s);
    const yieldFor = async (round: number) => {
      const gone = await s.inLine(`agent:q${round}`, 0);
      const asking = await s.pass(10, YIELD);
      const worker = longTurns.find(
        (turn) => turn.executionId === asking.yieldsRequested[0]?.executionId,
      );
      if (worker === undefined) throw new Error("no turn asked");
      longTurns.splice(longTurns.indexOf(worker), 1);
      await leaves(s, gone);
      return worker;
    };

    const first = await yieldFor(0);
    const next = await s.inLine("agent:next", 0);
    await yieldsSlot(s, first);
    let before = s.backend.launched.length;
    await s.pass(10, YIELD);
    expect(s.backend.launched.slice(before)).toEqual([next]);
    expect(s.backend.launched).not.toContain(back);

    // Minutes on, short work leaves: the turn first in line comes back into
    // the one long slot, and the other is back over the share.
    await releasedLongAgo(s, first.sessionId);
    await leaves(s, next);
    before = s.backend.launched.length;
    await s.pass(10, YIELD);
    expect(s.backend.launched.slice(before)).toEqual([back]);
    expect(await longHeld(s)).toBe(longShare(10));

    const second = await yieldFor(1);
    await yieldsSlot(s, second);
    before = s.backend.launched.length;
    await s.pass(10, YIELD);
    expect(s.backend.launched.slice(before)).toEqual([second.sessionId]);
    expect(s.backend.launched).not.toContain(first.sessionId);
    expect(await longHeld(s)).toBe(longShare(10));
  }, 300_000);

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

  test("under the reservation lock a turn that yielded just now is ahead of a turn back over the long share first in line: with one long slot left it is reserved it, and the other is not", async () => {
    const s = await staged();
    const { back, longTurns } = await backOverTheShare(s);
    const [mine] = longTurns;
    if (mine === undefined) throw new Error("no long turn");
    await yieldsSlot(s, mine);
    const line = await s.store.inspectDemand({ limit: 20 });
    expect([line.longRunning, line.longHeld]).toEqual([8, 6]);
    const reserve = (sessionId: string) =>
      s.store.reserveLaunch({
        backend: "local_docker",
        image: "sha256:worker",
        now: new Date(),
        queue: TEST_QUEUE,
        resources: RESOURCES,
        sessionId,
        slotLimit: 10,
        long: {
          turnSec: SEAT_RULES.longTurnSec,
          sessionSec: SEAT_RULES.longSessionSec,
          slots: longShare(10),
        },
      });
    expect(await reserve(back)).toBeNull();
    expect(await reserve(mine.sessionId)).not.toBeNull();
    expect(await reserve(back)).toBeNull();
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

describe("a turn's end on PGlite", () => {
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

const integration = testDatabaseUrl() ? describe : describe.skip;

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

  test("two reservations of long work at once take the one long slot left once", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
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
          slotLimit: 10,
          long: {
            turnSec: SEAT_RULES.longTurnSec,
            sessionSec: SEAT_RULES.longSessionSec,
            slots: 1,
          },
        });

      // Both wait for the reservation lock held elsewhere: long work
      // counted before the lock would read none held, twice.
      const holder = await holdLock(opened.pool, "executions:reserve_launch");
      const both = Promise.all(waiting.map(reserve));
      await until(
        async () => (await lockWaiters(opened.pool)) === 2,
        "both reservations waiting for the lock",
      );
      await holder.query("ROLLBACK");
      holder.release();

      // The second, counting under the lock, reads the first one's slot.
      expect((await both).filter((intent) => intent !== null)).toHaveLength(1);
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
