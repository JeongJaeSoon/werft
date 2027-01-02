import { afterEach, describe, expect, test } from "bun:test";
import type { WorkerEvent } from "@werft-ai/contracts";
import { queueOwnerKeySchema } from "@werft-ai/contracts/queue-keys";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  type ManagedExecution,
  runScheduler,
  SEAT_RULES,
  seatHandoversWanted,
  type TerminateExecutionResult,
  type WarmLaunchIntent,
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
import { Pool } from "pg";
import {
  createPostgresSchedulerStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  events,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { planLaunchFor, TEST_QUEUE } from "../testing/launches.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import {
  claimedSession,
  moveToPartition,
  newPartitionedSession,
} from "../testing/sessions.ts";
import { NEW_WORKER_LINE, stoppedBackgroundLine } from "./cut-off-input.ts";
import { turnPersonFlags } from "./queue-keys.ts";

/*
 * A seat handover on the store: which workers the scheduler may ask to stop
 * the background work their session left running, what a worker's poll does
 * about the ask, and that neither a worker with a turn nor one whose capture
 * failed loses anything to it. The suite runs on PostgreSQL in CI, where the ask
 * and a poll that hands a turn out race for real, and on PGlite without one.
 */

const LIMITS = { storageLimitBytes: 1e15 };
const BUDGET = { costUsd: 1_000, tokens: null };
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 };
const NO_LOGS = { error: () => {}, info: () => {}, warn: () => {} };
/** The idle time workers are started with. */
const IDLE_SEC = 120;
const UNTOLD_S = SEAT_RULES.handoverUntoldMs / 1_000;
const ENTRUST_S = SEAT_RULES.yieldEntrustMs / 1_000;
/**
 * How long a session nobody waits on stands in line ahead of a person who
 * waited a minute: ahead by the line, and short of taking a person's seat.
 */
const AHEAD_S = SEAT_RULES.personSeatOpensAfterMs / 1_000 - 60;
const DOCKER = "local_docker";

/** A provider that already runs what the test launched, and records the rest. */
class RunningBackend implements ExecutionBackend {
  readonly kind = DOCKER;
  readonly running = new Map<string, ManagedExecution>();
  readonly launched: string[] = [];
  /** The credential issued to each launch this backend built. */
  readonly nonces = new Map<string, string>();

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

  ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    return this.build(intent);
  }

  ensureWarm(intent: WarmLaunchIntent): Promise<EnsureExecutionResult> {
    return this.build(intent);
  }

  async markWarmGiven(ref: ExecutionRef, sessionId: string): Promise<void> {
    const found = this.running.get(ref.executionId);
    if (found) found.sessionId = sessionId;
  }

  private async build(
    intent: LaunchIntent | WarmLaunchIntent,
  ): Promise<EnsureExecutionResult> {
    if (!this.running.has(intent.executionId)) {
      this.nonces.set(intent.executionId, await intent.issueBootstrapNonce());
      if (intent.sessionId !== null) this.launched.push(intent.sessionId);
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

/** Who asked for a turn, as the store writes it (`turnPersonFlags`). */
type Requester = { kind: string; method?: string; handedOn?: boolean };
const WEB: Requester = { kind: "user", method: "web_session" };
const SLACK_MENTION: Requester = {
  kind: "user",
  method: "slack_link",
  handedOn: true,
};
const KEY: Requester = { kind: "api_key", method: "api_key" };

function stage({ db, connectForLock }: Opened) {
  const gateway = testWorkerGateway(db, CATALOG);
  const work = createPostgresWorkerUnitOfWork(db);
  const store = createPostgresSchedulerStore(db, {
    sessionBudget: BUDGET,
    connectForLock,
  });
  const backend = new RunningBackend();
  const ago = (seconds: number) =>
    sql`clock_timestamp() - ${seconds} * interval '1 second'`;

  /** A claimed worker whose session's first turn is still running. */
  async function attached() {
    const caller = testCaller(crypto.randomUUID());
    const worker = await claimedSession(db, gateway, caller);
    backend.runs(worker.executionId, worker.sessionId);
    const first = await gateway.nextInput(worker.principal, worker.scope);
    if (!first.input) throw new Error("no input delivered");
    return {
      ...worker,
      caller,
      ref: { executionId: worker.executionId, generation: 1 },
      fence: {
        sessionId: worker.sessionId,
        attemptId: worker.scope.attempt_id,
        leaseEpoch: worker.scope.lease_epoch,
        executionGeneration: worker.scope.execution_generation,
        authRevision: worker.scope.auth_revision,
      },
    };
  }
  type Worker = Awaited<ReturnType<typeof attached>>;

  /** The worker's running turn ends, under no checkpoint unless one is given. */
  async function turnEnds(worker: Worker, turnId: string, revision?: number) {
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      finalize_key: `${worker.scope.attempt_id}:${turnId}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint:
        revision === undefined
          ? null
          : {
              revision,
              manifest_ref: `manifests/${worker.sessionId}/${revision}`,
              manifest_sha256: "c".repeat(64),
            },
    });
  }

  /**
   * The session's last turn ended `idleS` seconds ago and its checkpoint
   * was refused for `reason`, as `by` reported it.
   */
  async function owes(
    worker: Worker,
    idleS: number,
    reason = "background_writer",
    by = worker.scope.attempt_id,
  ) {
    await db
      .update(sessions)
      .set({ checkpointPendingReason: reason, checkpointPendingAttemptId: by })
      .where(eq(sessions.id, worker.sessionId));
    await db
      .update(turns)
      .set({ endedAt: ago(idleS) })
      .where(
        and(
          eq(turns.sessionId, worker.sessionId),
          eq(turns.status, "completed"),
        ),
      );
    await db
      .update(workerLaunches)
      .set({ slotReservedAt: ago(idleS + 600) })
      .where(eq(workerLaunches.executionId, worker.executionId));
  }

  /** A worker whose session left background work running `idleS` seconds ago. */
  async function background(idleS = 600) {
    const worker = await attached();
    await turnEnds(worker, "1");
    await owes(worker, idleS);
    return worker;
  }

  /** A session in line for `owner`, its first turn asked for by `requester`. */
  async function inLine(requester: Requester, owner: string, waitedS = 60) {
    const { sessionId } = await newPartitionedSession(db, "handover");
    const requesterAuth =
      requester.method === undefined ? null : { method: requester.method };
    await db
      .update(turns)
      .set({
        queueOwner: queueOwnerKeySchema.parse(owner),
        queueSince: ago(waitedS),
        requesterKind: requester.kind,
        requesterAuth,
        ...turnPersonFlags({
          requesterKind: requester.kind,
          requesterAuth,
          handedOn: requester.handedOn ?? false,
        }),
      })
      .where(eq(turns.sessionId, sessionId));
    // Only a session with a plan that launches is in the line.
    await planLaunchFor(db, sessionId);
    return sessionId;
  }

  async function append(worker: Worker, message: string) {
    const appended = await createPostgresSessionUnitOfWork(
      db,
    ).appendInputAtomic({
      principal: worker.caller,
      sessionId: worker.sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      message,
      limits: LIMITS,
    });
    expect(appended.outcome).toBe("accepted");
  }

  const poll = (worker: Worker) =>
    gateway.nextInput(worker.principal, worker.scope);

  async function stateOf(worker: Pick<Worker, "executionId">) {
    const [row] = await db
      .select({
        asked: sql<boolean>`${workerLaunches.handoverRequestedAt} IS NOT NULL`,
        told: sql<boolean>`${workerLaunches.handoverToldAt} IS NOT NULL`,
        drained: sql<boolean>`${workerLaunches.drainRequestedAt} IS NOT NULL`,
        held: sql<boolean>`${workerLaunches.slotReleasedAt} IS NULL`,
        attempt: attempts.state,
        admission: sessions.admissionState,
      })
      .from(workerLaunches)
      .innerJoin(attempts, eq(attempts.id, workerLaunches.claimedAttemptId))
      .innerJoin(sessions, eq(sessions.id, attempts.sessionId))
      .where(eq(workerLaunches.executionId, worker.executionId));
    if (!row) throw new Error("no launch");
    return row;
  }

  /** The handover asked of the worker was told to it `seconds` ago. */
  async function toldAgo(worker: Pick<Worker, "executionId">, seconds: number) {
    await db
      .update(workerLaunches)
      .set({
        handoverRequestedAt: ago(seconds + 1),
        handoverToldAt: ago(seconds),
      })
      .where(eq(workerLaunches.executionId, worker.executionId));
  }

  /** The worker is gone: its slot comes back. */
  async function gone(worker: Pick<Worker, "executionId">) {
    backend.running.delete(worker.executionId);
    await work.confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
  }

  /** The worker stops its background work, says so, and captures outside the turn. */
  async function stopsAndCaptures(worker: Worker, commands: string[]) {
    await work.commitEventsAtomic({
      fence: worker.fence,
      turnId: null,
      now: new Date(),
      events: [
        {
          event: "system",
          data: {
            type: "system",
            subtype: "background_tasks_stopped",
            commands,
            reason: "seat_handover",
          },
          source_sequence: 1,
          occurred_at: new Date().toISOString(),
        } as WorkerEvent,
      ],
    });
    const committed = await work.commitCheckpointAtomic({
      fence: worker.fence,
      now: new Date(),
      turnId: "1",
      checkpoint: {
        revision: 0,
        manifest_ref: `manifests/${worker.sessionId}/0`,
        manifest_sha256: "c".repeat(64),
      },
    });
    expect(committed.outcome).toBe("committed");
  }

  const pass = (
    slotLimit: number,
    warmSeats = 0,
    logger: Parameters<typeof runScheduler>[0]["logger"] = NO_LOGS,
  ) =>
    runScheduler({
      backend,
      image: "sha256:worker",
      installedIsolation: { standard: true, highest: false },
      logger,
      resources: RESOURCES,
      slotLimit,
      store,
      warmSeats: async () => warmSeats,
      workerIdleSec: async () => IDLE_SEC,
      turnYield: async () => ({
        enabled: false,
        holdSec: SEAT_RULES.slotHoldSec,
      }),
    });

  const waits = () => store.backgroundWaits(DOCKER);
  const ask = (worker: Worker) =>
    store.requestSeatHandover(worker.ref, IDLE_SEC);

  /**
   * A worker of `who` whose first turn ended under a checkpoint, with a
   * second input queued, holding its slot past the hold time: at its turn's
   * end it competes for the slot again.
   */
  async function atTurnEnd(who: string) {
    const worker = await attached();
    await turnEnds(worker, "1", 0);
    await append(worker, "second input");
    const owner = queueOwnerKeySchema.parse(who);
    await db
      .update(turns)
      .set({ queueOwner: owner })
      .where(eq(turns.sessionId, worker.sessionId));
    await db
      .update(workerLaunches)
      .set({
        queueOwner: owner,
        slotReservedAt: ago(SEAT_RULES.slotHoldSec + 1),
      })
      .where(eq(workerLaunches.executionId, worker.executionId));
    return worker;
  }

  /** The worker asks for its next turn, its slot judged over `slotLimit` slots. */
  const turnEnd = (worker: Worker, slotLimit: number) =>
    testWorkerGateway(db, CATALOG, {
      options: {
        sessionBudget: BUDGET,
        leaseTtlMs: 60_000,
        sleep: async () => {},
        seats: {
          slotLimit,
          ownerSharePercent: SEAT_RULES.ownerSharePercent,
          slotHoldSec: SEAT_RULES.slotHoldSec,
          longTurnSec: SEAT_RULES.longTurnSec,
        },
      },
    }).nextInput(worker.principal, worker.scope);

  return {
    ago,
    append,
    ask,
    atTurnEnd,
    attached,
    background,
    backend,
    db,
    gateway,
    gone,
    inLine,
    owes,
    pass,
    poll,
    stateOf,
    stopsAndCaptures,
    store,
    toldAgo,
    turnEnd,
    turnEnds,
    waits,
    work,
  };
}

function seatHandover(open: () => Promise<Opened>) {
  let opened: Opened | undefined;
  const staged = async () => {
    opened = await open();
    return stage(opened);
  };
  afterEach(async () => {
    await opened?.close();
    opened = undefined;
  });
  const ids = (workers: readonly { executionId: string }[]) =>
    workers.map((worker) => worker.executionId);

  test("a worker whose session left background work running is listed with how long it idled, and no idle stop is asked of it", async () => {
    const s = await staged();
    const worker = await s.background(600);

    const listed = await s.waits();

    expect(listed.asked).toEqual([]);
    expect(listed.stopping).toBe(0);
    expect<unknown>(listed.workers).toEqual([
      {
        ...worker.ref,
        sessionId: worker.sessionId,
        idleForMs: expect.any(Number),
        busy: false,
        stayed: false,
        unsaved: false,
      },
    ]);
    const idleForMs = listed.workers[0]?.idleForMs ?? 0;
    expect(idleForMs).toBeGreaterThanOrEqual(600_000);
    expect(idleForMs).toBeLessThan(660_000);
    // It owes a checkpoint: the idle stop, which leaves on a failed capture, is not for it.
    expect((await s.store.idleWorkers(DOCKER)).idle).toEqual([]);
    expect(await s.store.requestIdleStop(worker.ref)).toBe("not_idle");
  }, 60_000);

  test("background workers are listed whatever order they idled in, each with its own idle time", async () => {
    const s = await staged();
    const five = await s.background(300);
    const ten = await s.background(600);

    const byIdle = (await s.waits()).workers.sort(
      (a, b) => b.idleForMs - a.idleForMs,
    );

    expect(ids(byIdle)).toEqual([ten.executionId, five.executionId]);
  }, 60_000);

  test("a session that owes its checkpoint for another reason, or by another attempt's report, is no background wait", async () => {
    const s = await staged();
    const worker = await s.attached();
    await s.turnEnds(worker, "1");
    for (const reason of [
      "publish_failed",
      "workspace_too_large",
      "tool_in_flight",
    ]) {
      await s.owes(worker, 600, reason);
      expect((await s.waits()).workers).toEqual([]);
      expect(await s.ask(worker)).toBe("not_waiting");
    }
    await s.owes(worker, 600, "background_writer", "another-attempt");
    expect((await s.waits()).workers).toEqual([]);
    expect(await s.ask(worker)).toBe("not_waiting");
    // No reason at all: an idle worker, the idle stop's to ask.
    await s.db
      .update(sessions)
      .set({ checkpointPendingReason: null, checkpointPendingAttemptId: null })
      .where(eq(sessions.id, worker.sessionId));
    expect((await s.waits()).workers).toEqual([]);
    expect(await s.ask(worker)).toBe("not_waiting");
    expect((await s.stateOf(worker)).asked).toBe(false);

    await s.owes(worker, 600);
    expect(ids((await s.waits()).workers)).toEqual([worker.executionId]);
    expect(await s.ask(worker)).toBe("requested");
  }, 60_000);

  test("a worker asked to drain, one still starting up, and one of a session not active are neither listed nor asked", async () => {
    const s = await staged();
    const draining = await s.background();
    expect(await s.store.requestDrain(draining.ref, 60_000)).not.toBeNull();
    const starting = await s.background();
    await s.db
      .update(sessions)
      .set({ restoreAttemptId: starting.scope.attempt_id })
      .where(eq(sessions.id, starting.sessionId));
    const pausing = await s.background();
    await s.db
      .update(sessions)
      .set({ admissionState: "pausing" })
      .where(eq(sessions.id, pausing.sessionId));

    const listed = await s.waits();

    expect(listed.workers).toEqual([]);
    // The drained one has no turn open: its slot is on its way back.
    expect(listed.stopping).toBe(1);
    expect(await s.ask(draining)).toBe("moved_on");
    expect(await s.ask(starting)).toBe("not_waiting");
    expect(await s.ask(pausing)).toBe("not_waiting");
    for (const worker of [draining, starting, pausing]) {
      expect((await s.stateOf(worker)).asked).toBe(false);
    }
  }, 60_000);

  test("a worker whose slot came back, or that is no longer meant to run, is not asked", async () => {
    const s = await staged();
    const left = await s.background();
    await s.gone(left);
    expect(await s.ask(left)).toBe("moved_on");

    const killed = await s.background();
    await s.db.execute(
      sql`UPDATE executions SET desired_state = 'terminated' WHERE id = ${killed.executionId}`,
    );
    expect((await s.waits()).workers).toEqual([]);
    expect(await s.ask(killed)).toBe("moved_on");
    // Another generation's reference names no launch.
    const other = await s.background();
    expect(
      await s.store.requestSeatHandover(
        { executionId: other.executionId, generation: 2 },
        IDLE_SEC,
      ),
    ).toBe("moved_on");
    expect((await s.stateOf(other)).asked).toBe(false);
  }, 60_000);

  test("a worker whose session has a turn running, awaiting a person, or queued reads busy and is refused", async () => {
    const s = await staged();
    const queued = await s.background();
    await s.append(queued, "input that came since");
    const running = await s.background();
    await s.append(running, "second input");
    // The worker is told first of what it left running: why it is not saved.
    expect((await s.poll(running)).input?.message).toEndWith("second input");
    const asking = await s.background();
    await s.append(asking, "second input");
    expect((await s.poll(asking)).input).not.toBeNull();
    await s.db
      .update(turns)
      .set({ status: "needs_input" })
      .where(
        and(eq(turns.sessionId, asking.sessionId), eq(turns.status, "running")),
      );

    const listed = await s.waits();

    expect(listed.workers.map((w) => w.busy)).toEqual([true, true, true]);
    for (const worker of [queued, running, asking]) {
      expect(await s.ask(worker)).toBe("not_waiting");
      expect((await s.stateOf(worker)).asked).toBe(false);
    }
  }, 60_000);

  test("a worker idle for less than the idle time is refused; past it, it is asked", async () => {
    const s = await staged();
    const young = await s.background(IDLE_SEC - 30);
    const old = await s.background(IDLE_SEC + 30);

    expect(await s.ask(young)).toBe("not_waiting");
    expect((await s.stateOf(young)).asked).toBe(false);
    expect(await s.ask(old)).toBe("requested");
    // A longer idle time the pass read refuses the same worker.
    const older = await s.background(IDLE_SEC + 30);
    expect(await s.store.requestSeatHandover(older.ref, IDLE_SEC + 60)).toBe(
      "not_waiting",
    );
  }, 60_000);

  test("an ask is written once, told on the worker's next poll that hands out nothing, and never as a drain", async () => {
    const s = await staged();
    const worker = await s.background();

    expect(await s.ask(worker)).toBe("requested");
    // Asked once: a second ask finds it asked already.
    expect(await s.ask(worker)).toBe("moved_on");
    expect(await s.stateOf(worker)).toMatchObject({
      asked: true,
      told: false,
      drained: false,
    });
    const before = await s.waits();
    expect(before.workers).toEqual([]);
    expect<unknown>(before.asked).toEqual([
      {
        ...worker.ref,
        sessionId: worker.sessionId,
        told: false,
        heardForMs: expect.any(Number),
      },
    ]);

    const answer = await s.poll(worker);

    expect(answer.input).toBeNull();
    expect(answer.stop_background).toBe(true);
    // Not a drain: a worker whose capture fails stays.
    expect(answer.draining).toBeUndefined();
    expect(await s.stateOf(worker)).toMatchObject({
      asked: true,
      told: true,
      drained: false,
      attempt: "running",
      admission: "active",
    });
    expect((await s.waits()).asked.map((a) => a.told)).toEqual([true]);
  }, 60_000);

  test("a poll with no ask standing says nothing of background work", async () => {
    const s = await staged();
    const worker = await s.background();

    const answer = await s.poll(worker);

    expect(answer.input).toBeNull();
    expect(answer.stop_background).toBeUndefined();
    expect((await s.stateOf(worker)).told).toBe(false);
  }, 60_000);

  test("a turn that came before the worker's poll is handed out and the ask taken back, untold", async () => {
    const s = await staged();
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    await s.append(worker, "the person is back");

    const answer = await s.poll(worker);

    expect(answer.input?.message).toEndWith("the person is back");
    expect(answer.stop_background).toBeUndefined();
    expect(await s.stateOf(worker)).toMatchObject({
      asked: false,
      told: false,
      attempt: "running",
    });
    expect((await s.waits()).asked).toEqual([]);
  }, 60_000);

  test("a worker that polls again after it was told stayed: the ask is taken back, its session goes on there, and it is not asked again in this idle stretch", async () => {
    const s = await staged();
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    expect((await s.poll(worker)).stop_background).toBe(true);

    // Its capture failed (or it stops for no one): it asks for input again.
    const again = await s.poll(worker);

    expect(again.input).toBeNull();
    expect(again.stop_background).toBeUndefined();
    expect(again.draining).toBeUndefined();
    expect(await s.stateOf(worker)).toMatchObject({
      asked: false,
      told: true,
      held: true,
      attempt: "running",
      admission: "active",
    });
    const listed = await s.waits();
    expect(listed.asked).toEqual([]);
    expect(listed.workers.map((w) => [w.executionId, w.stayed])).toEqual([
      [worker.executionId, true],
    ]);
    expect(await s.ask(worker)).toBe("not_waiting");
    expect((await s.poll(worker)).stop_background).toBeUndefined();
    // Its next input is this worker's, not a new launch's.
    await s.append(worker, "after the build stopped");
    expect((await s.poll(worker)).input?.message).toEndWith(
      "after the build stopped",
    );
    expect((await s.stateOf(worker)).admission).toBe("active");
  }, 60_000);

  test("once its session ran another turn and left background work again, a worker that stayed may be asked again", async () => {
    const s = await staged();
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    expect((await s.poll(worker)).stop_background).toBe(true);
    await s.poll(worker);
    expect(await s.ask(worker)).toBe("not_waiting");

    await s.append(worker, "start the build again");
    const second = await s.poll(worker);
    if (!second.input) throw new Error("no input delivered");
    await s.turnEnds(worker, second.input.turn_id);
    // Left with background work again, and idle past the idle time since.
    await s.owes(worker, 600);
    await s.db
      .update(workerLaunches)
      .set({ handoverToldAt: s.ago(900) })
      .where(eq(workerLaunches.executionId, worker.executionId));

    const listed = await s.waits();

    expect(listed.workers.map((w) => w.stayed)).toEqual([false]);
    expect(await s.ask(worker)).toBe("requested");
    // The time it was told before is older than this ask: not told yet.
    expect((await s.waits()).asked.map((a) => a.told)).toEqual([false]);
    expect((await s.poll(worker)).stop_background).toBe(true);
    expect((await s.waits()).asked.map((a) => a.told)).toEqual([true]);
  }, 60_000);

  test("a worker asked to drain after the ask goes the drain's way: its poll says draining and tells of no handover", async () => {
    const s = await staged();
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    expect(await s.store.requestDrain(worker.ref, 60_000)).not.toBeNull();

    const answer = await s.poll(worker);

    expect(answer.draining).toBe(true);
    expect(answer.stop_background).toBeUndefined();
    expect((await s.stateOf(worker)).told).toBe(false);
    // On its way out by the drain: counted once, and not as an ask.
    const listed = await s.waits();
    expect(listed.asked).toEqual([]);
    expect(listed.stopping).toBe(1);
  }, 60_000);

  test("the waiting poll's lock-free question is true for an ask not told yet, and false again once it was told", async () => {
    const s = await staged();
    const worker = await s.background();
    const pending = () =>
      s.work.nextInputPending({ fence: worker.fence, budget: BUDGET });
    expect(await pending()).toBe(false);

    expect(await s.ask(worker)).toBe("requested");
    expect(await pending()).toBe(true);
    expect((await s.poll(worker)).stop_background).toBe(true);

    // Told: nothing new to say until the worker asks again.
    expect(await pending()).toBe(false);
  }, 60_000);

  test("an ask counts as a slot on its way back for the untold time from when it was asked, and again from when its worker was told; past that it does not, told or not", async () => {
    const s = await staged();
    const worker = await s.background();
    const stopping = async () =>
      ids((await s.store.idleWorkers(DOCKER)).stopping);
    const askedAgo = (seconds: number) =>
      s.db
        .update(workerLaunches)
        .set({ handoverRequestedAt: s.ago(seconds) })
        .where(eq(workerLaunches.executionId, worker.executionId));
    expect(await stopping()).toEqual([]);

    expect(await s.ask(worker)).toBe("requested");
    expect(await stopping()).toEqual([worker.executionId]);
    await askedAgo(UNTOLD_S - 30);
    expect(await stopping()).toEqual([worker.executionId]);
    await askedAgo(UNTOLD_S + 30);
    expect(await stopping()).toEqual([]);
    expect((await s.waits()).asked.map((a) => a.told)).toEqual([false]);

    // Told, it counts from then, however long ago it was asked.
    await askedAgo(UNTOLD_S - 30);
    expect((await s.poll(worker)).stop_background).toBe(true);
    const heard = (times: { asked: number; told: number }) =>
      s.db
        .update(workerLaunches)
        .set({
          handoverRequestedAt: s.ago(times.asked),
          handoverToldAt: s.ago(times.told),
        })
        .where(eq(workerLaunches.executionId, worker.executionId));
    await heard({ asked: UNTOLD_S * 10, told: UNTOLD_S - 30 });
    expect(await stopping()).toEqual([worker.executionId]);
    // The handover's own slot is not among the stage's other slots coming.
    expect((await s.waits()).stopping).toBe(0);
    expect(
      (await s.waits()).asked.map((a) => a.heardForMs <= UNTOLD_S * 1_000),
    ).toEqual([true]);

    // Told longer ago than that with its slot not back: no slot is counted
    // on from it, and the ask stands for its worker to finish.
    await heard({ asked: UNTOLD_S * 10, told: UNTOLD_S + 1 });
    expect(await stopping()).toEqual([]);
    const late = await s.waits();
    expect(late.stopping).toBe(0);
    expect(
      late.asked.map((a) => [a.told, a.heardForMs > UNTOLD_S * 1_000]),
    ).toEqual([[true, true]]);
    expect(await s.stateOf(worker)).toMatchObject({
      asked: true,
      told: true,
      held: true,
      attempt: "running",
    });
  }, 60_000);

  test("a poll that comes after the untold time is told nothing and has the ask taken back: one worker stops for the one person, and this one may be asked again", async () => {
    const s = await staged();
    const older = await s.background(600);
    const newer = await s.background(300);
    await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([older.ref]);
    // No poll of it came for longer than the untold time: the next is asked.
    await s.db
      .update(workerLaunches)
      .set({ handoverRequestedAt: s.ago(UNTOLD_S + 30) })
      .where(eq(workerLaunches.executionId, older.executionId));
    expect((await s.pass(2)).seatHandoversAsked).toEqual([newer.ref]);
    expect((await s.poll(newer)).stop_background).toBe(true);

    const late = await s.poll(older);

    expect(late.input).toBeNull();
    expect(late.stop_background).toBeUndefined();
    expect(late.draining).toBeUndefined();
    expect(await s.stateOf(older)).toMatchObject({
      asked: false,
      told: false,
      held: true,
      attempt: "running",
      admission: "active",
    });
    // Nothing is left for the waiting poll to read, and no worker to ask.
    expect(
      await s.work.nextInputPending({ fence: older.fence, budget: BUDGET }),
    ).toBe(false);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([]);
    // Never told, it did not stay: it is listed as before, and may be asked.
    const listed = await s.waits();
    expect(listed.workers.map((w) => [w.executionId, w.stayed])).toEqual([
      [older.executionId, false],
    ]);
    expect(await s.ask(older)).toBe("requested");
    expect((await s.poll(older)).stop_background).toBe(true);
  }, 60_000);

  test("a worker told of a handover and on its way out still brings the person's slot: no second worker is asked, whoever stands before the person in line", async () => {
    const s = await staged();
    const older = await s.background(600);
    const newer = await s.background(300);
    // In line first, and nobody waits on it.
    await s.inLine(KEY, "agent:key", AHEAD_S);
    const persons = await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([older.ref]);
    expect((await s.poll(older)).stop_background).toBe(true);
    await s.stopsAndCaptures(older, ["npm"]);
    // It goes as an idle worker does: it says so before its slot is back.
    await s.gateway.heartbeat(older.token, {
      ...older.scope,
      attempt_state: "draining",
    });
    expect((await s.stateOf(older)).attempt).toBe("draining");

    const listed = await s.waits();
    const next = await s.pass(2);

    expect(next.seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(newer)).asked).toBe(false);
    // Still the person's slot, not one the line shares out in its order.
    expect(listed.asked.map((a) => [a.executionId, a.told])).toEqual([
      [older.executionId, true],
    ]);
    expect(listed.stopping).toBe(0);
    // Its slot back, the person launches in it ahead of the key's session.
    await s.gone(older);
    await s.pass(2);
    expect(s.backend.launched).toEqual([persons]);
    expect((await s.stateOf(newer)).asked).toBe(false);
  }, 60_000);

  test("a worker told longer ago than the untold time with its slot not back is counted on no more: the pass asks the next worker for the person, the first is left to finish, and its slot when it comes is the person's first all the same", async () => {
    const s = await staged();
    const older = await s.background(600);
    const newer = await s.background(300);
    // In line first, and nobody waits on it.
    await s.inLine(KEY, "agent:key", AHEAD_S);
    const persons = await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([older.ref]);
    expect((await s.poll(older)).stop_background).toBe(true);
    // Told within the untold time: still the person's slot on its way.
    await s.toldAgo(older, UNTOLD_S - 30);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(newer)).asked).toBe(false);

    await s.toldAgo(older, UNTOLD_S + 1);
    const late = await s.pass(2);

    expect(late.seatHandoversAsked).toEqual([newer.ref]);
    // Its capture is its own to finish: nothing is taken back or torn down.
    expect(late.seatHandoversWithdrawn).toEqual([]);
    expect(await s.stateOf(older)).toMatchObject({
      asked: true,
      told: true,
      held: true,
      drained: false,
      attempt: "running",
      admission: "active",
    });
    // Asked already, it is no worker to ask again, and one ask is counted.
    expect((await s.waits()).workers).toEqual([]);
    expect(await s.ask(older)).toBe("moved_on");
    expect((await s.pass(2)).seatHandoversAsked).toEqual([]);

    // It captures and goes after all: its slot is the person's first, ahead
    // of the key's session, and the ask the next worker was not told of yet
    // is taken back with nobody left waiting on it.
    await s.stopsAndCaptures(older, ["npm"]);
    await s.gone(older);
    const back = await s.pass(2);
    expect(s.backend.launched).toEqual([persons]);
    expect(back.seatHandoversWithdrawn).toEqual([newer.ref]);
    expect(await s.stateOf(newer)).toMatchObject({ asked: false, held: true });
  }, 60_000);

  test("a worker told longer ago than the untold time is not asked again in this idle stretch: not while its ask stands, and not once its capture failed and it stayed", async () => {
    const s = await staged();
    const worker = await s.background(600);
    await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(1)).seatHandoversAsked).toEqual([worker.ref]);
    expect((await s.poll(worker)).stop_background).toBe(true);
    await s.toldAgo(worker, UNTOLD_S + 1);

    // The person still waits and no slot is counted on: it is the only
    // worker, and it is not asked a second time.
    expect((await s.pass(1)).seatHandoversAsked).toEqual([]);
    expect((await s.waits()).workers).toEqual([]);
    expect(await s.ask(worker)).toBe("moved_on");
    expect(await s.stateOf(worker)).toMatchObject({ asked: true, told: true });

    // Its capture failed after all: it polls again, and stays.
    const again = await s.poll(worker);
    expect(again.stop_background).toBeUndefined();
    expect(again.draining).toBeUndefined();
    expect(await s.stateOf(worker)).toMatchObject({
      asked: false,
      told: true,
      held: true,
      attempt: "running",
      admission: "active",
    });
    expect(
      (await s.waits()).workers.map((w) => [w.executionId, w.stayed]),
    ).toEqual([[worker.executionId, true]]);
    expect(await s.ask(worker)).toBe("not_waiting");
    expect((await s.pass(1)).seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(worker)).asked).toBe(false);
    expect((await s.poll(worker)).stop_background).toBeUndefined();
  }, 60_000);

  test("a worker on its way out later than the untold time after it was told goes as any worker does: its slot is one the line shares, and no ask", async () => {
    const s = await staged();
    const older = await s.background(600);
    const newer = await s.background(300);
    await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([older.ref]);
    expect((await s.poll(older)).stop_background).toBe(true);
    await s.stopsAndCaptures(older, ["npm"]);
    await s.gateway.heartbeat(older.token, {
      ...older.scope,
      attempt_state: "draining",
    });
    await s.toldAgo(older, UNTOLD_S - 30);
    const inTime = await s.waits();
    expect(inTime.asked.map((a) => a.executionId)).toEqual([older.executionId]);
    expect(inTime.stopping).toBe(0);

    await s.toldAgo(older, UNTOLD_S + 1);
    const late = await s.waits();

    expect(late.asked).toEqual([]);
    expect(late.stopping).toBe(1);
    expect(ids((await s.store.idleWorkers(DOCKER)).stopping)).toEqual([
      older.executionId,
    ]);
    // Counted once, as a slot coming: no second worker for the one person.
    expect((await s.pass(2)).seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(newer)).asked).toBe(false);
  }, 60_000);

  test("an ask with a turn open on its session is no slot on its way back", async () => {
    const s = await staged();
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    await s.db
      .update(turns)
      .set({ status: "running", endedAt: null })
      .where(eq(turns.sessionId, worker.sessionId));

    expect((await s.store.idleWorkers(DOCKER)).stopping).toEqual([]);
  }, 60_000);

  test("an ask not told yet is taken back; one that was told is the worker's to finish", async () => {
    const s = await staged();
    const untold = await s.background();
    const told = await s.background();
    const never = await s.background();
    expect(await s.ask(untold)).toBe("requested");
    expect(await s.ask(told)).toBe("requested");
    expect((await s.poll(told)).stop_background).toBe(true);

    expect(await s.store.withdrawSeatHandover(untold.ref)).toBe(true);
    expect(await s.store.withdrawSeatHandover(untold.ref)).toBe(false);
    expect(await s.store.withdrawSeatHandover(told.ref)).toBe(false);
    expect(await s.store.withdrawSeatHandover(never.ref)).toBe(false);

    expect(await s.stateOf(untold)).toMatchObject({
      asked: false,
      told: false,
    });
    expect(await s.stateOf(told)).toMatchObject({ asked: true, told: true });
    // Taken back untold, it may be asked again, and its poll tells nothing.
    expect((await s.poll(untold)).stop_background).toBeUndefined();
    expect(ids((await s.waits()).workers).sort()).toEqual(
      [untold.executionId, never.executionId].sort(),
    );
    expect(await s.ask(untold)).toBe("requested");
  }, 60_000);

  test("a slot counts as handed over only when its worker was told and left while the ask stood, and only for the entrust time", async () => {
    const s = await staged();
    const handedOver = async () =>
      (await s.store.inspectDemand({ limit: 1 })).handedOver;
    const releasedAgo = (worker: { executionId: string }, seconds: number) =>
      s.db
        .update(workerLaunches)
        .set({ slotReleasedAt: s.ago(seconds) })
        .where(eq(workerLaunches.executionId, worker.executionId));
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    expect((await s.poll(worker)).stop_background).toBe(true);
    // Told and still here: nothing came back yet.
    expect(await handedOver()).toBe(0);

    await s.gone(worker);
    expect(await handedOver()).toBe(1);
    await releasedAgo(worker, ENTRUST_S - 10);
    expect(await handedOver()).toBe(1);
    await releasedAgo(worker, ENTRUST_S + 10);
    expect(await handedOver()).toBe(0);

    // Asked, never told, and gone by another way.
    const untold = await s.background();
    expect(await s.ask(untold)).toBe("requested");
    await s.gone(untold);
    expect(await handedOver()).toBe(0);
    // Told, stayed, and gone later by its own idle time.
    const stayed = await s.background();
    expect(await s.ask(stayed)).toBe("requested");
    expect((await s.poll(stayed)).stop_background).toBe(true);
    await s.poll(stayed);
    await s.gone(stayed);
    expect(await handedOver()).toBe(0);
  }, 60_000);

  test("with a slot handed over the line is read for a person past an owner's source's limit, though the caller asked for no person's seat", async () => {
    const s = await staged();
    const first = await s.inLine(KEY, "agent:a", 900);
    for (const waitedS of [800, 700]) await s.inLine(KEY, "agent:a", waitedS);
    const person = await s.inLine(WEB, "agent:a", 60);
    const worker = await s.background();
    expect(await s.ask(worker)).toBe("requested");
    expect((await s.poll(worker)).stop_background).toBe(true);
    await s.gone(worker);

    const line = await s.store.inspectDemand({ limit: 1 });

    expect(line.handedOver).toBe(1);
    const mine = line.waiting.filter((w) => w.owner === "agent:a");
    expect(mine.map((w): string => w.sessionId).sort()).toEqual(
      [first, person].sort(),
    );
    expect(mine.find((w) => w.sessionId === person)?.awaitedByPerson).toBe(
      true,
    );
  }, 60_000);

  for (const [what, requester, owner] of [
    ["sent on the web", WEB, "user:web-person"],
    ["their Slack mention handed on", SLACK_MENTION, "agent:slack-agent"],
  ] as const) {
    test(`a person waiting on a turn ${what} has the background worker idle longest asked, and takes its slot ahead of a key's session before them in line`, async () => {
      const s = await staged();
      const five = await s.background(300);
      const ten = await s.background(600);
      // In line first, and nobody waits on it.
      const keys = await s.inLine(KEY, "agent:key", AHEAD_S);
      const persons = await s.inLine(requester, owner, 60);
      const line = await s.store.inspectDemand({ limit: 10, personFirst: 1 });
      expect<string[]>(
        line.waiting
          .filter((w) => w.awaitedByPerson === true)
          .map((w) => w.sessionId),
      ).toEqual([persons]);

      const first = await s.pass(2);

      expect(first.launched).toEqual([]);
      expect(first.idleWorkersStopped).toEqual([]);
      expect(first.seatHandoversAsked).toEqual([ten.ref]);
      expect((await s.stateOf(five)).asked).toBe(false);
      // Still wanted, and its slot counted as coming: no second worker.
      expect((await s.pass(2)).seatHandoversAsked).toEqual([]);

      expect((await s.poll(ten)).stop_background).toBe(true);
      await s.stopsAndCaptures(ten, ["npm", "tsc"]);
      await s.gone(ten);
      const next = await s.pass(2);

      expect(s.backend.launched).toEqual([persons]);
      expect(next.seatHandoversAsked).toEqual([]);
      expect((await s.stateOf(five)).asked).toBe(false);
      const stillInLine = await s.store.inspectDemand({ limit: 10 });
      expect<string[]>(stillInLine.waiting.map((w) => w.sessionId)).toEqual([
        keys,
      ]);
    }, 60_000);
  }

  test("a key's session in line past the time a person's seat opens takes the slot a handover gave back, by the line, and the person has the next worker asked", async () => {
    const s = await staged();
    const five = await s.background(300);
    const ten = await s.background(600);
    // In line first and nobody waits on it, a minute past that time.
    const keys = await s.inLine(KEY, "agent:key", AHEAD_S + 120);
    const persons = await s.inLine(WEB, "user:web-person", 60);

    expect((await s.pass(2)).seatHandoversAsked).toEqual([ten.ref]);
    expect((await s.poll(ten)).stop_background).toBe(true);
    await s.gone(ten);
    const next = await s.pass(2);

    expect(s.backend.launched).toEqual([keys]);
    expect(next.seatHandoversAsked).toEqual([five.ref]);
    expect((await s.poll(five)).stop_background).toBe(true);
    await s.gone(five);
    await s.pass(2);
    expect(s.backend.launched).toEqual([keys, persons]);
  }, 60_000);

  test("sessions nobody waits on ask no handover, however long they stand in line", async () => {
    const s = await staged();
    const worker = await s.background(600);
    await s.inLine(KEY, "agent:key", 900);
    await s.inLine({ kind: "slack_bot" }, "agent:bot", 900);
    const looking = await s.inLine({ kind: "routine" }, "agent:routine", 900);
    const world = await routineWorld(s.db);
    const look = await createPostgresRoutineStore(s.db).create(
      routineInput(world, {
        kind: "look_around",
        sources: [{ id: crypto.randomUUID(), kind: "past_tasks" }],
      }),
    );
    await s.db
      .update(turns)
      .set({ requesterId: look.id })
      .where(eq(turns.sessionId, looking));

    const summary = await s.pass(1);

    expect(summary.seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(worker)).asked).toBe(false);
  }, 60_000);

  test("with a warm seat to give no worker is asked; once it was given too, the next person has the background worker idle longest asked, and takes its slot", async () => {
    const s = await staged();
    const five = await s.background(300);
    const ten = await s.background(600);
    expect((await s.pass(3, 1)).warmStarted).toHaveLength(1);
    // Warm workers are started for the default partition.
    const person = async (owner: string) => {
      const sessionId = await s.inLine(WEB, owner, 60);
      await moveToPartition(s.db, sessionId, "default");
      return sessionId;
    };

    await person("user:first");
    const given = await s.pass(2, 1);
    expect(given.warmGiven).toHaveLength(1);
    expect(given.seatHandoversAsked).toEqual([]);

    const second = await person("user:second");
    const full = await s.pass(3, 1);
    expect(full.launched).toEqual([]);
    expect(full.seatHandoversAsked).toEqual([ten.ref]);
    expect((await s.stateOf(five)).asked).toBe(false);

    expect((await s.poll(ten)).stop_background).toBe(true);
    await s.stopsAndCaptures(ten, ["npm", "tsc"]);
    await s.gone(ten);
    await s.pass(3, 1);
    expect(s.backend.launched).toEqual([second]);
    const [stopped] = await s.db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(
          eq(events.sessionId, ten.sessionId),
          sql`${events.payload}->>'subtype' = 'background_tasks_stopped'`,
        ),
      );
    expect(stopped?.payload).toMatchObject({ commands: ["npm", "tsc"] });
  }, 60_000);

  test("a routine's session in line asks a handover", async () => {
    const s = await staged();
    const worker = await s.background(600);
    await s.inLine({ kind: "slack_bot" }, "agent:bot", 900);
    await s.inLine({ kind: "routine" }, "agent:routine", 900);
    const sink = new MemoryLogSink();

    const summary = await s.pass(1, 0, createLogger({ sinks: [sink] }));

    expect(summary.seatHandoversAsked).toEqual([worker.ref]);
    expect(
      sink.records.find((record) =>
        record.message.startsWith("Background work asked to stop"),
      ),
    ).toMatchObject({ fields: { person_waiting: 0, routine_waiting: 1 } });
  }, 60_000);

  test("a handover stops no work for good: the session comes back on its next input from the checkpoint its worker took, told what was stopped", async () => {
    const s = await staged();
    const worker = await s.background(600);
    const persons = await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(1)).seatHandoversAsked).toEqual([worker.ref]);
    expect((await s.poll(worker)).stop_background).toBe(true);
    await s.stopsAndCaptures(worker, ["npm", "tsc"]);
    await s.gone(worker);

    // Its session waits for input as after any idle exit: active, not in line.
    const [left] = await s.db
      .select({
        admission: sessions.admissionState,
        pending: sessions.checkpointPendingReason,
        revision: sessions.checkpointRevision,
      })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    expect(left).toEqual({ admission: "active", pending: null, revision: 0 });
    await s.pass(1);
    expect(s.backend.launched).toEqual([persons]);

    await s.append(worker, "is the build done?");
    await s.pass(2);
    expect(s.backend.launched).toEqual([persons, worker.sessionId]);
    const [launch] = await s.db
      .select({ executionId: workerLaunches.executionId })
      .from(workerLaunches)
      .where(
        and(
          eq(workerLaunches.sessionId, worker.sessionId),
          sql`${workerLaunches.slotReleasedAt} IS NULL`,
        ),
      );
    if (!launch) throw new Error("not launched again");
    const nonce = s.backend.nonces.get(launch.executionId);
    if (nonce === undefined) throw new Error("no credential issued");
    const claimed = await s.gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: 2,
        credential: { kind: "launch_nonce", nonce },
      },
    );
    // The checkpoint its old worker took before it left is what it restores.
    expect(claimed.restore?.revision).toBe(0);
    const again = workerOf(claimed, launch.executionId);
    const delivered = await s.gateway.nextInput(again.principal, again.scope);
    expect(delivered.input?.message).toBe(
      `${NEW_WORKER_LINE}\n\n${stoppedBackgroundLine(["npm", "tsc"], true)}\n\nis the build done?`,
    );
  }, 60_000);

  test("a worker whose capture failed keeps its slot and its session, and the pass asks the next one for the person still waiting", async () => {
    const s = await staged();
    const older = await s.background(600);
    const newer = await s.background(300);
    const persons = await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([older.ref]);
    expect((await s.poll(older)).stop_background).toBe(true);

    // Its capture failed: it stays, and polls again.
    expect((await s.poll(older)).stop_background).toBeUndefined();
    const next = await s.pass(2);

    expect(next.seatHandoversAsked).toEqual([newer.ref]);
    expect(await s.stateOf(older)).toMatchObject({
      asked: false,
      held: true,
      drained: false,
      attempt: "running",
      admission: "active",
    });
    // The pass after asks it no more: it stayed in this idle stretch.
    expect((await s.pass(2)).seatHandoversAsked).toEqual([]);
    expect((await s.stateOf(older)).asked).toBe(false);
    // The second worker captures and goes: the person launches in its slot.
    expect((await s.poll(newer)).stop_background).toBe(true);
    await s.stopsAndCaptures(newer, ["sleep"]);
    await s.gone(newer);
    await s.pass(2);
    expect(s.backend.launched).toEqual([persons]);
    // And the session whose capture failed goes on where it was.
    await s.append(older, "carry on");
    expect((await s.poll(older)).input?.message).toEndWith("carry on");
  }, 60_000);

  test("the person who got another slot before the worker polled has the ask taken back by the next pass", async () => {
    const s = await staged();
    const worker = await s.background(600);
    const other = await s.attached();
    const persons = await s.inLine(WEB, "user:newcomer", 60);
    expect((await s.pass(2)).seatHandoversAsked).toEqual([worker.ref]);

    // Another worker's turn ended and it left: a slot is free.
    await s.turnEnds(other, "1", 0);
    await s.gone(other);
    const next = await s.pass(2);

    expect(s.backend.launched).toEqual([persons]);
    expect(next.seatHandoversWithdrawn).toEqual([worker.ref]);
    expect(await s.stateOf(worker)).toMatchObject({
      asked: false,
      told: false,
    });
    expect((await s.poll(worker)).stop_background).toBeUndefined();
  }, 60_000);

  test("with no slot coming back, a session at its turn's end gives its slot to the person waiting in line", async () => {
    const s = await staged();
    await s.background(600);
    const ending = await s.atTurnEnd("agent:a");
    await s.inLine(WEB, "user:newcomer", 60);

    const answer = await s.turnEnd(ending, 2);

    expect(answer.input).toBeNull();
    expect(answer.draining).toBe(true);
    expect((await s.stateOf(ending)).attempt).toBe("draining");
  }, 60_000);

  test("a handover under way is a slot coming back at a turn's end too: the same session keeps its slot and takes its next turn", async () => {
    const s = await staged();
    const background = await s.background(600);
    const ending = await s.atTurnEnd("agent:a");
    await s.inLine(WEB, "user:newcomer", 60);
    expect(await s.ask(background)).toBe("requested");

    const answer = await s.turnEnd(ending, 2);

    // The person's slot is the one the handover brings: no second slot goes.
    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
    expect((await s.stateOf(ending)).attempt).toBe("running");
  }, 60_000);

  test("a handover told longer ago than the untold time is no slot coming back at a turn's end: the session gives its own to the person waiting", async () => {
    const s = await staged();
    const background = await s.background(600);
    const ending = await s.atTurnEnd("agent:a");
    await s.inLine(WEB, "user:newcomer", 60);
    expect(await s.ask(background)).toBe("requested");
    expect((await s.poll(background)).stop_background).toBe(true);
    await s.toldAgo(background, UNTOLD_S + 1);

    const answer = await s.turnEnd(ending, 2);

    expect(answer.input).toBeNull();
    expect(answer.draining).toBe(true);
    expect((await s.stateOf(ending)).attempt).toBe("draining");
  }, 60_000);

  test("a handover told within the untold time is a slot coming back at a turn's end: the session keeps its own", async () => {
    const s = await staged();
    const background = await s.background(600);
    const ending = await s.atTurnEnd("agent:a");
    await s.inLine(WEB, "user:newcomer", 60);
    expect(await s.ask(background)).toBe("requested");
    expect((await s.poll(background)).stop_background).toBe(true);
    await s.toldAgo(background, UNTOLD_S - 30);

    const answer = await s.turnEnd(ending, 2);

    expect(answer.input?.message).toBe("second input");
    expect(answer.draining).toBeUndefined();
  }, 60_000);

  test("the pure verdict over what the store read asks the longest idle of the workers it listed", async () => {
    const s = await staged();
    await s.background(300);
    const ten = await s.background(600);
    await s.background(IDLE_SEC - 30);
    await s.inLine(WEB, "user:newcomer", 60);
    const waits = await s.waits();
    const line = await s.store.inspectDemand({ limit: 10, personFirst: 3 });

    const verdict = seatHandoversWanted({
      slotLimit: 3,
      ownerSharePercent: SEAT_RULES.ownerSharePercent,
      free: 0,
      returning: waits.stopping,
      owners: line.owners,
      waiting: line.waiting,
      idleMs: IDLE_SEC * 1_000,
      askAfterWaitMs: SEAT_RULES.yieldAskAfterWaitMs,
      untoldMs: SEAT_RULES.handoverUntoldMs,
      workers: waits.workers,
      asked: waits.asked,
      now: new Date(),
    });

    expect(ids(verdict.ask)).toEqual([ten.executionId]);
    expect(verdict.spare).toHaveLength(1);
  }, 60_000);
}

const integration = testDatabaseUrl() ? describe : describe.skip;
const withoutPostgres = testDatabaseUrl() ? () => undefined : describe;

withoutPostgres("a seat handover on PGlite", () => {
  seatHandover(async () => {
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

integration("a seat handover on PostgreSQL", () => {
  const openPg = async (): Promise<Opened & { pool: Pool }> => {
    const database = await createTempDatabase({ prefix: "handover_it" });
    const pool = new Pool({ connectionString: database.url, max: 8 });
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

  seatHandover(openPg);

  async function until(check: () => Promise<boolean>, what: string) {
    for (let tries = 0; !(await check()); tries += 1) {
      if (tries > 500) throw new Error(`never happened: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** Transactions waiting for a row lock some other transaction holds. */
  async function rowLockWaiters(pool: Pool): Promise<number> {
    const { rows } = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE wait_event_type = 'Lock' AND datname = current_database()`,
    );
    return rows[0]?.count ?? 0;
  }

  test("a slot handed over with more running than the slot limit, raced for by two people: one has it and as many run as before", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      for (let round = 0; round < 8; round += 1) {
        const worker = await s.background();
        const people = [
          await s.inLine(WEB, `user:a-${round}`),
          await s.inLine(WEB, `user:b-${round}`),
        ];
        expect(await s.ask(worker)).toBe("requested");
        expect((await s.poll(worker)).stop_background).toBe(true);
        await s.gone(worker);

        const reserved = await Promise.all(
          people.map((sessionId) =>
            s.store.reserveLaunch({
              backend: DOCKER,
              image: "sha256:worker",
              now: new Date(),
              queue: TEST_QUEUE,
              resources: RESOURCES,
              sessionId,
              // Each round's winner stays: from the second on, more run.
              slotLimit: 1,
              takesHandedOver: true,
            }),
          ),
        );

        expect(reserved.filter((launch) => launch !== null)).toHaveLength(1);
        const { activeExecutionCount, handedOverLeft } =
          await s.store.inspectDemand({ limit: 1 });
        expect(activeExecutionCount).toBe(round + 1);
        expect(handedOverLeft).toBe(0);
      }
    } finally {
      await opened.close();
    }
  }, 120_000);

  test("an ask and a poll that hands a turn out, raced: the turn is never handed to a worker with the ask left standing", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      for (let round = 0; round < 12; round += 1) {
        const worker = await s.background();
        await s.append(worker, `input ${round}`);
        // The turn is queued: whichever takes the session first, the other
        // reads what it wrote.
        const first = round % 2 === 0 ? s.ask(worker) : undefined;
        const polling = s.poll(worker);
        const [outcome, answer] = await Promise.all([
          first ?? s.ask(worker),
          polling,
        ]);
        // A queued turn makes it busy: the ask is refused either way.
        expect(outcome).toBe("not_waiting");
        expect(answer.stop_background).toBeUndefined();
        expect(answer.input?.message).toEndWith(`input ${round}`);
        expect(await s.stateOf(worker)).toMatchObject({
          asked: false,
          told: false,
          attempt: "running",
        });
      }
    } finally {
      await opened.close();
    }
  }, 120_000);

  test("an ask that committed while a turn was being queued is taken back by the poll that hands the turn out", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      for (let round = 0; round < 12; round += 1) {
        const worker = await s.background();
        expect(await s.ask(worker)).toBe("requested");
        // The input and the poll race the ask already written.
        const [, answer] = await Promise.all([
          s.append(worker, `input ${round}`),
          (async () => {
            for (;;) {
              const polled = await s.poll(worker);
              if (polled.input !== null || polled.stop_background) {
                return polled;
              }
            }
          })(),
        ]);
        const state = await s.stateOf(worker);
        if (answer.input !== null) {
          // The turn came first: handed out, and the ask is gone.
          expect(answer.stop_background).toBeUndefined();
          expect(state).toMatchObject({ asked: false, told: false });
        } else {
          // The poll came first: told, and the turn waits for the worker's
          // next poll, which takes the ask back and hands it out.
          expect(state).toMatchObject({ asked: true, told: true });
          const next = await s.poll(worker);
          expect(next.input?.message).toEndWith(`input ${round}`);
          expect((await s.stateOf(worker)).asked).toBe(false);
        }
      }
    } finally {
      await opened.close();
    }
  }, 120_000);

  test("the ask takes the launch row before the session's, and a poll that finds the launch row taken hands out nothing instead of waiting for it", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      const worker = await s.background();
      // Not asked yet: an asked launch row matches no ask's lock at all, so
      // only this one's ask can be seen waiting for its row.
      const unasked = await s.background();
      expect(await s.ask(worker)).toBe("requested");
      // Another transaction holds both launch rows, as a pass that confirms
      // the executions gone would.
      const holder = await opened.pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM worker_launches WHERE execution_id IN ($1, $2) FOR UPDATE",
          [worker.executionId, unasked.executionId],
        );

        const answer = await s.poll(worker);

        // It did not wait under its session lock, and told nothing.
        expect(answer.input).toBeNull();
        expect(answer.stop_background).toBeUndefined();
        expect(await rowLockWaiters(opened.pool)).toBe(0);
        // An ask waits for the launch row first, holding no session.
        const other = s.ask(unasked);
        await until(
          async () => (await rowLockWaiters(opened.pool)) === 1,
          "the ask waiting for the launch row",
        );
        const { rows } = await opened.pool.query(
          "SELECT id FROM sessions WHERE id = $1 FOR UPDATE SKIP LOCKED",
          [unasked.sessionId],
        );
        expect(rows).toHaveLength(1);
        await holder.query("ROLLBACK");
        expect(await other).toBe("requested");
      } finally {
        holder.release();
      }
      // The row free again, the next poll tells the worker.
      expect((await s.poll(worker)).stop_background).toBe(true);
    } finally {
      await opened.close();
    }
  }, 120_000);

  test("a waiting poll that finds the launch row taken hands out nothing, reads again at each short wait, and tells the worker on the first one after the row is free", async () => {
    const opened = await openPg();
    try {
      const s = stage(opened);
      const worker = await s.background();
      expect(await s.ask(worker)).toBe("requested");
      // A gateway that listens for notifications, so a poll nothing is
      // queued for would wait 5 s; its waits end only when the test says.
      const naps: number[] = [];
      let endNap = () => {};
      const sink = new MemoryLogSink();
      const waiting = testWorkerGateway(opened.db, CATALOG, {
        work: createPostgresWorkerUnitOfWork(opened.db, {
          logger: createLogger({ level: "debug", sinks: [sink] }),
        }),
        wakeup: {
          listening: true,
          wait: (_sessionId, signal) =>
            new Promise<void>((resolve) => {
              signal.addEventListener("abort", () => resolve(), {
                once: true,
              });
            }),
        },
        options: {
          sessionBudget: BUDGET,
          leaseTtlMs: 60_000,
          sleep: (ms) =>
            new Promise<void>((resolve) => {
              naps.push(ms);
              endNap = resolve;
            }),
        },
      });
      const missed = () =>
        sink.records
          .filter((record) => record.message.startsWith("Seat handover not"))
          .map((record) => record.fields?.missed);
      // Another transaction holds the launch row, as the scheduler's does
      // while it asks, takes back, or confirms the execution gone.
      const holder = await opened.pool.connect();
      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM worker_launches WHERE execution_id = $1 FOR UPDATE",
          [worker.executionId],
        );
        let answered = false;
        const polling = waiting
          .nextInput(worker.principal, { ...worker.scope, wait_ms: 20_000 })
          .then((answer) => {
            answered = true;
            return answer;
          });
        await until(async () => naps.length === 1, "the poll's first wait");
        // Nothing handed out, nobody waiting on a row lock, and the wait is
        // the short one.
        expect(answered).toBe(false);
        expect(naps).toEqual([250]);
        expect(await rowLockWaiters(opened.pool)).toBe(0);
        expect((await s.stateOf(worker)).told).toBe(false);

        // Still held at the next wake: read again, and missed again.
        endNap();
        await until(async () => naps.length === 2, "the poll's second wait");
        expect(answered).toBe(false);
        expect(naps).toEqual([250, 250]);
        expect(missed()).toEqual([1, 2]);

        await holder.query("ROLLBACK");
        endNap();
        const answer = await polling;

        // Told on the first wake after the row was free.
        expect(answer.input).toBeNull();
        expect(answer.stop_background).toBe(true);
        expect(naps).toEqual([250, 250]);
        expect(missed()).toEqual([1, 2]);
        expect(await s.stateOf(worker)).toMatchObject({
          asked: true,
          told: true,
        });
      } finally {
        holder.release();
      }
    } finally {
      await opened.close();
    }
  }, 120_000);
});
