import { afterEach, describe, expect, test } from "bun:test";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  type ManagedExecution,
  ownerShare,
  runScheduler,
  SEAT_RULES,
  type SeatSettings,
  type SessionCatalog,
  type TerminateExecutionResult,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { and, eq, sql } from "drizzle-orm";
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
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { TEST_QUEUE } from "../testing/launches.ts";
import { claimedSession, newPartitionedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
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
    return worker;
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

  const pass = (slotLimit: number) =>
    runScheduler({
      backend,
      image: "sha256:worker",
      logger: NO_LOGS,
      resources: RESOURCES,
      slotLimit,
      store,
    });

  return {
    attached,
    backend,
    db,
    gone,
    inLine,
    openLong,
    pass,
    ranLong,
    stateOf,
    store,
    turnEnd,
  };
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

  test("a worker of an owner past its share hands its slot back at the turn's end when another owner waits", async () => {
    const s = await staged();
    expect(ownerShare(2)).toBe(1);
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

  test("an owner past its share gives a slot back before the hold time; a session inside its share keeps its slot until then", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true });
    await s.attached("agent:a", { ended: false });
    const b1 = await s.attached("agent:b", { ended: true });
    await s.inLine("agent:new");
    // Three slots of three, a share of one: `a` runs two, `b` one.
    expect(ownerShare(3)).toBe(1);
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

  test("a turn's end judges by the installation's own share", async () => {
    const s = await staged();
    const a1 = await s.attached("agent:a", { ended: true });
    await s.attached("agent:a", { ended: false });
    await s.inLine("agent:b");
    // Two slots are the whole share at 100%, and past the default one.
    expect(ownerShare(2, 100)).toBe(2);
    const inside = await s.turnEnd(a1, 2, { ownerSharePercent: 100 });
    expect(inside.input?.message).toBe("second input");
    expect(inside.draining).toBeUndefined();
  }, 60_000);

  /**
   * A session in line whose turns ran past the long-session time today. Its
   * slot came back before the hold time, so no rule against trading a slot
   * to and fro keeps it out.
   */
  async function longInLine(s: Awaited<ReturnType<typeof staged>>) {
    const worker = await s.attached("agent:b", { ended: true });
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

  /** Holds the turn-end lock on a connection of its own until released. */
  async function holdLock(pool: Pool): Promise<PoolClient> {
    const holder = await pool.connect();
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      TURN_END_RETURN_LOCK,
    ]);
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
