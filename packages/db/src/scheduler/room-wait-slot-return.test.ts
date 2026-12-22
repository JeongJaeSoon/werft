import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { TURN_SLOT_YIELDED_REASON } from "@werft-ai/contracts";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  hashWorkerToken,
  type LaunchIntent,
  lineOrderOf,
  ROOM_WAIT_BEFORE_SLOT_RETURN_MS,
  runScheduler,
  type SchedulerLogger,
  type SchedulerRunSummary,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  checkpoints,
  events,
  executions,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { LINE_ORDER } from "../sessions/line-facts.ts";
import { gaveSlotBackForRoom } from "../sessions/room-wait.ts";
import { planLaunchFor } from "../testing/launches.ts";
import { sessionPinColumns, testClaimCatalog } from "../testing/spec-pins.ts";

/**
 * A worker Pod that only its own session cannot place — its volume bound to
 * a full zone or a node that is gone — while other sessions' Pods find
 * room: whole scheduler passes on the real store.
 */

const REPOSITORY = {
  repositoryId: "repo-a",
  url: "https://example.invalid/repo.git",
  branch: "main",
};
const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };
const IDLE_STOP_FOR_ROOM =
  "Idle worker asked to stop; a launch waits for its room";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;

const keyOf = (ref: ExecutionRef) => `${ref.executionId}#${ref.generation}`;

/** Every Pod runs, except those of `pinned` sessions: Pending, Unschedulable. */
class PinnedRoomBackend implements ExecutionBackend {
  readonly kind = "kubernetes" as const;
  readonly pods = new Map<string, LaunchIntent>();
  readonly nonces = new Map<string, string>();
  readonly pinned = new Set<string>();
  readonly terminated: string[] = [];

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string): Promise<string> {
    return `sha256:${reference}`;
  }

  private stateOf(intent: LaunchIntent): "pending" | "running" {
    return this.pinned.has(intent.sessionId) ? "pending" : "running";
  }

  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    const existing = this.pods.get(keyOf(intent));
    if (existing) {
      return {
        created: false,
        providerRef: keyOf(intent),
        state: this.stateOf(existing),
      };
    }
    this.nonces.set(keyOf(intent), await intent.issueBootstrapNonce());
    this.pods.set(keyOf(intent), intent);
    return {
      created: true,
      providerRef: keyOf(intent),
      state: this.stateOf(intent),
    };
  }

  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const intent = this.pods.get(keyOf(ref));
    if (!intent) {
      return {
        found: false,
        observedAt: new Date(),
        providerRef: null,
        state: "unknown",
      };
    }
    return this.pinned.has(intent.sessionId)
      ? {
          found: true,
          observedAt: new Date(),
          providerRef: keyOf(ref),
          state: "pending",
          unschedulable: {
            message:
              "0/3 nodes are available: 1 node(s) had volume node affinity conflict, 2 Insufficient memory.",
          },
        }
      : {
          found: true,
          observedAt: new Date(),
          providerRef: keyOf(ref),
          state: "running",
        };
  }

  async listManaged() {
    return [...this.pods.values()].map((intent) => ({
      current: true,
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef: keyOf(intent),
      sessionId: intent.sessionId,
      state: this.stateOf(intent),
    }));
  }

  async terminate(ref: ExecutionRef) {
    this.terminated.push(keyOf(ref));
    return this.pods.delete(keyOf(ref))
      ? { outcome: "terminated" as const, providerRef: keyOf(ref) }
      : { outcome: "absent" as const };
  }
}

const logged: Array<{
  level: string;
  message: string;
  fields?: Record<string, unknown> | undefined;
}> = [];
const logger: SchedulerLogger = {
  error: (message, fields) => logged.push({ level: "error", message, fields }),
  info: (message, fields) => logged.push({ level: "info", message, fields }),
  warn: (message, fields) => logged.push({ level: "warn", message, fields }),
};

const summaries: SchedulerRunSummary[] = [];

async function pass(
  backend: ExecutionBackend,
  slotLimit = 1,
  now?: () => Date,
): Promise<SchedulerRunSummary> {
  const summary = await runScheduler({
    backend,
    image: "worker:test",
    installedIsolation: { standard: true, highest: false },
    logger,
    resources: RESOURCES,
    slotLimit,
    store,
    ...(now === undefined ? {} : { now }),
  });
  summaries.push(summary);
  return summary;
}

async function queuedSession(
  admissionState: "active" | "resuming" = "active",
): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    admissionState,
    ...(admissionState === "resuming" ? { checkpointRevision: 3 } : {}),
    ...sessionPinColumns(),
    branch: REPOSITORY.branch,
    id,
    ownerId: "owner-a",
    partition: "default",
    repoUrl: REPOSITORY.url,
    repositoryId: REPOSITORY.repositoryId,
  });
  if (admissionState === "resuming") {
    await db.insert(checkpoints).values({
      sessionId: id,
      revision: 3,
      manifestRef: `${id}/checkpoints/3/manifest.json`,
      manifestSha256: createHash("sha256").update(id).digest("hex"),
    });
  }
  await db.insert(turns).values({
    message: "hello",
    sequence: 1,
    sessionId: id,
    status: "queued",
  });
  await db
    .insert(unassignedSessions)
    .values({ sessionId: id, partition: "default" });
  return id;
}

/** As if the slot was taken and the wait began `interval` ago. */
async function age(sessionId: string, interval: string) {
  await client.query(
    `UPDATE worker_launches
       SET capacity_wait_since = clock_timestamp() - $1::interval,
           slot_reserved_at = clock_timestamp() - $1::interval
     WHERE session_id = $2 AND slot_released_at IS NULL`,
    [interval, sessionId],
  );
}

async function launchesOf(sessionId: string) {
  return db
    .select()
    .from(workerLaunches)
    .where(eq(workerLaunches.sessionId, sessionId))
    .orderBy(workerLaunches.slotReservedAt);
}

async function heldLaunch(sessionId: string) {
  const [launch] = await db
    .select()
    .from(workerLaunches)
    .where(
      and(
        eq(workerLaunches.sessionId, sessionId),
        isNull(workerLaunches.slotReleasedAt),
      ),
    );
  return launch;
}

/** Passes until `done` holds, at most `most` of them. */
async function passUntil(
  backend: ExecutionBackend,
  done: () => Promise<boolean>,
  most = 4,
  slotLimit = 1,
) {
  for (let i = 0; i < most; i += 1) {
    if (await done()) return;
    await pass(backend, slotLimit);
  }
  expect(await done()).toBe(true);
}

/** What the wait must never have done to the session's work. */
async function untouched(sessionId: string, admission: "active" | "resuming") {
  expect(
    await db
      .select({ status: turns.status, reason: turns.terminalReason })
      .from(turns)
      .where(eq(turns.sessionId, sessionId)),
  ).toEqual([{ status: "queued", reason: null }]);
  const [session] = await db
    .select({ admission: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  expect(session?.admission).toBe(admission);
  expect(
    await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        sql`${events.sessionId} = ${sessionId} AND ${events.payload}::text LIKE '%CAPACITY%'`,
      ),
  ).toEqual([]);
  for (const launch of await launchesOf(sessionId)) {
    expect(launch.launchFailureCount).toBe(0);
    expect(launch.claimedAttemptId).toBeNull();
  }
}

beforeEach(async () => {
  logged.length = 0;
  summaries.length = 0;
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => {
        const result = await client.query<Record<string, unknown>>(text);
        return { rows: result.rows };
      },
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
});

afterEach(async () => {
  await client.close();
});

/**
 * One slot. The stuck session waits a day, gives its slot back so the
 * session behind it runs, and is tried again from the line; twice over.
 */
async function stuckBehindNoOne(admission: "active" | "resuming") {
  const backend = new PinnedRoomBackend();
  const stuck = await queuedSession(admission);
  backend.pinned.add(stuck);
  const resumeReceipt = crypto.randomUUID();
  if (admission === "resuming") {
    await db.insert(receipts).values({
      id: resumeReceipt,
      ownerId: "owner-a",
      operation: "resume",
      targetRef: { session_id: stuck, turn_id: null, request_id: null },
      status: "accepted",
    });
  }
  await pass(backend);
  const behind = await queuedSession();
  expect((await pass(backend)).waitingForCapacity).toHaveLength(1);
  expect(await launchesOf(behind)).toEqual([]);

  for (const [round, waited] of [
    [1, "1 day 1 minute"],
    [2, "15 minutes 1 second"],
  ] as const) {
    const held = await heldLaunch(stuck);
    if (!held) throw new Error(`round ${round}: nothing held`);
    await age(stuck, waited);

    // Its slot goes back to the line; the session behind it launches.
    const returned = await pass(backend);
    expect(returned.slotsReturnedForRoom.map((r) => r.executionId)).toEqual([
      held.executionId,
    ]);
    await passUntil(
      backend,
      async () => (await heldLaunch(behind)) !== undefined,
    );
    expect(backend.terminated).toContain(
      keyOf({ executionId: held.executionId, generation: held.generation }),
    );
    expect(await heldLaunch(stuck)).toBeUndefined();
    await untouched(stuck, admission);
    expect(
      await db
        .select({ id: unassignedSessions.sessionId })
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, stuck)),
    ).toEqual([{ id: stuck }]);

    // Its mark goes by, and the session behind it gives the slot up in
    // turn: the stuck one is next in line, and is tried again on a new
    // launch. While marked it would stand behind the session behind it.
    await windowGoesBy(stuck);
    const ahead = await heldLaunch(behind);
    if (!ahead) throw new Error("nothing launched behind");
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, ahead.executionId));
    await passUntil(
      backend,
      async () => (await heldLaunch(stuck)) !== undefined,
    );
    expect(await launchesOf(stuck)).toHaveLength(round + 1);
    await untouched(stuck, admission);
    await pass(backend);
    expect((await heldLaunch(stuck))?.capacityWaitSince ?? null).not.toBeNull();
  }

  expect(summaries.flatMap((s) => s.launchesQuarantined)).toEqual([]);
  expect(summaries.flatMap((s) => s.launchesBackingOff)).toEqual([]);
  expect(summaries.flatMap((s) => s.failedLaunches)).toEqual([]);
  // No idle worker was ever there to ask: a slot it gave back asks
  // nothing more on its behalf.
  expect(logged.filter((l) => l.message === IDLE_STOP_FOR_ROOM)).toEqual([]);
  expect(logged.filter((l) => l.level === "error")).toEqual([]);
  if (admission === "resuming") {
    const [receipt] = await db
      .select({ status: receipts.status })
      .from(receipts)
      .where(eq(receipts.id, resumeReceipt));
    expect(receipt?.status).toBe("accepted");
  }
}

describe("a Pod only its own session cannot place, one slot", () => {
  test("an active session waits a day, gives its slot back so the session behind it runs, and is tried again from the line, twice over, failing and counting nothing", async () => {
    await stuckBehindNoOne("active");
  }, 60_000);

  test("a resuming session waits a day, gives its slot back so the session behind it runs, and is tried again from the line, twice over, still resuming with its receipt open and nothing counted", async () => {
    await stuckBehindNoOne("resuming");
  }, 60_000);
});

describe("returnSlotAfterRoomWait", () => {
  async function waitingLaunch() {
    const backend = new PinnedRoomBackend();
    const sessionId = await queuedSession();
    backend.pinned.add(sessionId);
    await pass(backend);
    await pass(backend);
    const launch = await heldLaunch(sessionId);
    if (!launch?.capacityWaitSince) throw new Error("not waiting");
    const ref = {
      executionId: launch.executionId,
      generation: launch.generation,
    };
    return { backend, ref, sessionId };
  }

  async function desiredOf(ref: ExecutionRef) {
    const [row] = await db
      .select({ desired: executions.desiredState })
      .from(executions)
      .where(eq(executions.id, ref.executionId));
    return row?.desired;
  }

  test("gives nothing back before the launch has waited that long", async () => {
    const { ref } = await waitingLaunch();
    expect(await store.returnSlotAfterRoomWait(ref, 60 * 60_000)).toBe(false);
    expect(await desiredOf(ref)).toBe("running");
  });

  test("writes the kill and shuts the door, and leaves the input, the session and the failure count as they were", async () => {
    const { ref, sessionId } = await waitingLaunch();
    await age(sessionId, "16 minutes");
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(true);
    expect(await desiredOf(ref)).toBe("terminated");
    const launch = await heldLaunch(sessionId);
    expect(launch?.nonceHash).toBeNull();
    expect(launch?.capacityWaitSince).toBeNull();
    // The provider's words stay: the session's next launch reads them.
    expect(launch?.capacityWaitMessage).not.toBeNull();
    await untouched(sessionId, "active");
    // Once is all: a second call finds nothing waiting.
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(false);
  });

  test("the session is marked in line for fifteen minutes from the return, and only its next launch, taken within them, knows it", async () => {
    const { backend, ref, sessionId } = await waitingLaunch();
    const returnedForRoom = async () => {
      // The line holds the sessions a pass has planned for.
      await planLaunchFor(db, sessionId);
      return (await store.inspectDemand({ limit: 100 })).waiting.find(
        (w) => w.sessionId === sessionId,
      )?.returnedForRoom;
    };
    const afterRoomReturnOf = async (executionId: string) =>
      (await store.listActiveExecutions("kubernetes")).find(
        (e) => e.executionId === executionId,
      )?.afterRoomReturn;
    const releasedAgo = (interval: string) =>
      client.query(
        `UPDATE worker_launches
           SET slot_released_at = clock_timestamp() - $1::interval
         WHERE execution_id = $2`,
        [interval, ref.executionId],
      );
    await age(sessionId, "16 minutes");
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(true);
    await store.confirmExecutionGone(ref.executionId, new Date(), null);
    expect(await returnedForRoom()).toBe(true);
    await releasedAgo("14 minutes 59 seconds");
    expect(await returnedForRoom()).toBe(true);
    await releasedAgo("15 minutes 1 second");
    expect(await returnedForRoom()).toBe(false);
    await releasedAgo("1 second");

    // Its next launch, at once: it knows.
    await pass(backend);
    const second = await heldLaunch(sessionId);
    if (!second) throw new Error("no second launch");
    expect(await afterRoomReturnOf(second.executionId)).toBe(true);

    // One after a launch that ended otherwise does not.
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, second.executionId));
    await passUntil(
      backend,
      async () => (await launchesOf(sessionId)).length === 3,
    );
    const third = await heldLaunch(sessionId);
    if (!third) throw new Error("no third launch");
    expect(await afterRoomReturnOf(third.executionId)).toBe(false);

    // Nor one taken more than fifteen minutes after the return.
    await passUntil(
      backend,
      async () => (await heldLaunch(sessionId))?.capacityWaitSince != null,
    );
    await age(sessionId, "16 minutes");
    const thirdRef = {
      executionId: third.executionId,
      generation: third.generation,
    };
    expect(await store.returnSlotAfterRoomWait(thirdRef, 15 * 60_000)).toBe(
      true,
    );
    await store.confirmExecutionGone(third.executionId, new Date(), null);
    await windowGoesBy(sessionId);
    await pass(backend);
    const fourth = await heldLaunch(sessionId);
    if (!fourth) throw new Error("no fourth launch");
    expect(await afterRoomReturnOf(fourth.executionId)).toBe(false);
  });

  test("the mark stands for less than fifteen minutes from the return: a second short of them it does, at them and a second past them it does not", async () => {
    const { ref, sessionId } = await waitingLaunch();
    await age(sessionId, "16 minutes");
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(true);
    await store.confirmExecutionGone(ref.executionId, new Date(), null);
    // Asked as of a time counted from the return itself: no clock moves
    // between the two, so the fifteen minutes are exact.
    const markedAt = async (fromThem: string) => {
      const [row] = await db
        .select({
          marked: gaveSlotBackForRoom(
            workerLaunches,
            sql`${workerLaunches.slotReleasedAt}
              + ${ROOM_WAIT_BEFORE_SLOT_RETURN_MS}::double precision * interval '1 millisecond'
              + ${fromThem}::interval`,
          ),
        })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, ref.executionId));
      return row?.marked;
    };

    expect(await markedAt("-1 second")).toBe(true);
    expect(await markedAt("0 seconds")).toBe(false);
    expect(await markedAt("1 second")).toBe(false);
  });

  test("leaves a launch already asked to go as it is, its door open", async () => {
    const { ref, sessionId } = await waitingLaunch();
    await age(sessionId, "16 minutes");
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, ref.executionId));
    expect(await store.returnSlotAfterRoomWait(ref, 15 * 60_000)).toBe(false);
    const launch = await heldLaunch(sessionId);
    expect(launch?.nonceHash).not.toBeNull();
    expect(launch?.capacityWaitSince).not.toBeNull();
  });
});

const RUNNABLE = testClaimCatalog([REPOSITORY]);

/** A turn for the session, signalling the line only when it holds no slot. */
async function input(sessionId: string) {
  const [last] = await db
    .select({ sequence: sql<number>`max(${turns.sequence})::int` })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  await db.insert(turns).values({
    message: "hello again",
    sequence: (last?.sequence ?? 0) + 1,
    sessionId,
    status: "queued",
  });
  if (!(await heldLaunch(sessionId))) {
    await db
      .insert(unassignedSessions)
      .values({ sessionId, partition: "default" })
      .onConflictDoNothing();
  }
}

/**
 * The worker of a session whose Pod placed: it binds, runs what is queued
 * to the end and goes idle; asked to go, it goes. True when an input ran.
 */
async function worker(backend: PinnedRoomBackend, sessionId: string) {
  const launch = await heldLaunch(sessionId);
  if (!launch || backend.pinned.has(sessionId)) return false;
  if (launch.drainRequestedAt !== null) {
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, launch.executionId));
    return false;
  }
  const queued = and(
    eq(turns.sessionId, sessionId),
    eq(turns.status, "queued"),
  );
  if (
    (await db.select({ id: turns.id }).from(turns).where(queued)).length === 0
  )
    return false;
  if (launch.claimedAttemptId === null) {
    const nonce = backend.nonces.get(keyOf(launch));
    if (!nonce) return false;
    const bound = await createPostgresWorkerUnitOfWork(db).claimAtomic({
      attemptId: `att-${crypto.randomUUID()}`,
      settingsGeneration: null,
      unsettledRepositoryIds: new Set(),
      unsettledConnectionIds: new Set(),
      budget: { costUsd: 1_000, tokens: null },
      credentialHash: hashWorkerToken(`wkt-${crypto.randomUUID()}`),
      credentialTtlMs: 60_000,
      egress: {
        providerHash: hashWorkerToken(`wep-${crypto.randomUUID()}`),
        repositoryHash: hashWorkerToken(`wer-${crypto.randomUUID()}`),
        objectStoreHash: hashWorkerToken(`weo-${crypto.randomUUID()}`),
        bindingsOf: () => ({
          provider: "provider",
          repository: "repository",
          object_store: "sessions/s/",
        }),
      },
      executionGeneration: launch.generation,
      executionId: launch.executionId,
      leaseTtlMs: 60_000,
      nonceHash: hashWorkerToken(nonce),
      now: new Date(),
      runnable: RUNNABLE,
    });
    if (bound.outcome !== "claimed") throw new Error(bound.outcome);
    await db
      .update(sessions)
      .set({ restoreAttemptId: null })
      .where(eq(sessions.id, sessionId));
  }
  await db
    .update(turns)
    .set({
      status: "completed",
      startedAt: sql`clock_timestamp()`,
      endedAt: sql`clock_timestamp()`,
    })
    .where(queued);
  return true;
}

/**
 * Fifteen minutes and a second go by for the session: its launch that
 * waits for room, and the slots it gave back.
 */
async function windowGoesBy(sessionId: string) {
  await client.query(
    `UPDATE worker_launches
       SET capacity_wait_since = capacity_wait_since - interval '15 minutes 1 second',
           slot_reserved_at = slot_reserved_at - interval '15 minutes 1 second'
     WHERE session_id = $1 AND slot_released_at IS NULL
       AND capacity_wait_since IS NOT NULL`,
    [sessionId],
  );
  await client.query(
    `UPDATE worker_launches
       SET slot_released_at = slot_released_at - interval '15 minutes 1 second',
           slot_reserved_at = slot_reserved_at - interval '15 minutes 1 second'
     WHERE session_id = $1 AND slot_released_at IS NOT NULL`,
    [sessionId],
  );
}

// Fifteen-minute windows: three hours. The pattern repeats from the second
// window on, and time here is rows aged against clock_timestamp(), so no
// calendar boundary is crossed or skipped by running fewer.
const WINDOWS = 12;

/**
 * `slots` slots; X's Pod never places, Y's always does. Y gets an input at
 * the start of each of the WINDOWS fifteen-minute windows once its last one
 * ran, its worker idle in between. What Y's inputs waited, in windows, after
 * X first gave its slot back, and the idle stops asked for anyone.
 */
async function windowsBesideAStuckSession(slots: number) {
  const backend = new PinnedRoomBackend();
  const x = await queuedSession();
  backend.pinned.add(x);
  await pass(backend, slots);
  const y = await queuedSession();
  let firstReturn: number | undefined;
  let came = 0;
  let counted = false;
  const waitedAfterReturn: number[] = [];
  let pending = true;
  const passes = async (count: number, window: number) => {
    for (let i = 0; i < count; i += 1) {
      const summary = await pass(backend, slots);
      if (firstReturn === undefined && summary.slotsReturnedForRoom.length) {
        firstReturn = logged.length;
      }
      if (await worker(backend, y)) {
        if (counted) waitedAfterReturn.push(window - came);
        pending = false;
      }
    }
  };
  for (let window = 0; window < WINDOWS; window += 1) {
    if (!pending) {
      await input(y);
      pending = true;
      came = window;
      counted = firstReturn !== undefined;
    }
    await passes(4, window);
    await windowGoesBy(x);
    await passes(4, window + 1);
    await passes(3, window + 1);
  }
  if (firstReturn === undefined) throw new Error("X never gave its slot back");
  const stopsFor = (reason: string, from = 0) =>
    logged.slice(from).filter((l) => l.fields?.reason === reason).length;
  return {
    backend,
    x,
    y,
    waitedAfterReturn,
    nodeStops: stopsFor("node_capacity"),
    nodeStopsAfterReturn: stopsFor("node_capacity", firstReturn),
    slotStops: stopsFor("slot_pressure"),
    yLaunches: (await launchesOf(y)).length,
    xLaunches: (await launchesOf(x)).length,
  };
}

describe("a session whose last launch gave its slot back for room, three hours beside a session that runs", () => {
  test("2 slots: it is tried again in the free slot every window and never asks the idle worker to go, so the other session's inputs never wait", async () => {
    const run = await windowsBesideAStuckSession(2);
    // Once, while its first launch still asked for room; never after.
    expect(run.nodeStops).toBe(1);
    expect(run.nodeStopsAfterReturn).toBe(0);
    expect(run.slotStops).toBe(0);
    expect(run.waitedAfterReturn).toEqual(Array(WINDOWS - 1).fill(0));
    expect(run.yLaunches).toBe(2);
    expect(run.xLaunches).toBe(WINDOWS + 1);
    await untouched(run.x, "active");
    expect(logged.filter((l) => l.level === "error")).toEqual([]);
  }, 120_000);

  test("1 slot: fifteen minutes after each return it is tried again, the idle worker asked to go, so every second input of the other session waits one window and none waits longer", async () => {
    const run = await windowsBesideAStuckSession(1);
    expect(run.nodeStops).toBe(0);
    expect(run.slotStops).toBe(WINDOWS / 2);
    expect(run.waitedAfterReturn).toEqual(
      Array.from({ length: WINDOWS - 1 }, (_, i) => i % 2),
    );
    expect(run.yLaunches).toBe(WINDOWS / 2);
    expect(run.xLaunches).toBe(WINDOWS / 2 + 1);
    await untouched(run.x, "active");
    expect(logged.filter((l) => l.level === "error")).toEqual([]);
  }, 120_000);
});

describe("a session whose last launch gave its slot back for room, its next launch at once", () => {
  test("2 slots: the seconds between fifteen minutes from the return and fifteen minutes of its own wait ask no idle worker to go", async () => {
    const backend = new PinnedRoomBackend();
    const x = await queuedSession();
    backend.pinned.add(x);
    await pass(backend, 2);
    await pass(backend, 2);
    await age(x, "16 minutes");
    expect((await pass(backend, 2)).slotsReturnedForRoom).toHaveLength(1);
    const y = await queuedSession();
    for (let i = 0; i < 4; i += 1) {
      await pass(backend, 2);
      await worker(backend, y);
    }
    const [first, second] = await launchesOf(x);
    if (!first?.slotReleasedAt || !second || second.slotReleasedAt) {
      throw new Error("X is not on its next launch");
    }
    expect(await heldLaunch(y)).toBeDefined();
    // Its slot came back 15:01 ago; it took the next one 5 s after that,
    // and its wait began 5 s later still.
    await client.query(
      `UPDATE worker_launches
         SET slot_released_at = clock_timestamp() - interval '15 minutes 1 second'
       WHERE execution_id = $1`,
      [first.executionId],
    );
    await client.query(
      `UPDATE worker_launches
         SET slot_reserved_at = clock_timestamp() - interval '14 minutes 56 seconds',
             capacity_wait_since = clock_timestamp() - interval '14 minutes 51 seconds'
       WHERE execution_id = $1`,
      [second.executionId],
    );
    const before = logged.length;
    const summary = await pass(backend, 2);
    expect(summary.waitingForCapacity).toHaveLength(1);
    expect(
      logged.slice(before).filter((l) => l.fields?.reason === "node_capacity"),
    ).toEqual([]);
    expect((await heldLaunch(y))?.drainRequestedAt).toBeNull();
  }, 60_000);
});

describe("a session whose last launch gave its slot back for room, once a node has room for it", () => {
  test("1 slot, the other session's worker never idle out: it runs fifteen minutes after its return, in the first window, after one idle stop", async () => {
    const backend = new PinnedRoomBackend();
    const x = await queuedSession();
    backend.pinned.add(x);
    await pass(backend);
    const y = await queuedSession();
    await pass(backend);
    await windowGoesBy(x);
    expect((await pass(backend)).slotsReturnedForRoom).toHaveLength(1);
    await passUntil(backend, () => worker(backend, y));
    expect(await heldLaunch(x)).toBeUndefined();
    // A node with room for it comes; Y gets an input every window.
    backend.pinned.delete(x);
    // In minutes after the return.
    let ranAt: number | undefined;
    for (let window = 0; window < 96 && ranAt === undefined; window += 1) {
      await input(y);
      for (let i = 0; i < 6 && ranAt === undefined; i += 1) {
        await pass(backend);
        await worker(backend, y);
        if (await worker(backend, x)) ranAt = window * 15;
      }
      await windowGoesBy(x);
    }
    expect(ranAt).toBe(15);
    expect(
      logged.filter((l) => l.fields?.reason === "slot_pressure"),
    ).toHaveLength(1);
    expect(await launchesOf(x)).toHaveLength(2);
    expect(logged.filter((l) => l.level === "error")).toEqual([]);
  }, 120_000);
});

/** A session waiting to carry on a 35-minute turn that yielded its slot. */
async function carrierOfYield(): Promise<string> {
  const id = await queuedSession();
  await db.delete(turns).where(eq(turns.sessionId, id));
  await db.insert(turns).values([
    {
      message: "long work",
      sequence: 1,
      sessionId: id,
      status: "interrupted",
      terminalReason: TURN_SLOT_YIELDED_REASON,
      startedAt: sql`clock_timestamp() - interval '40 minutes'`,
      endedAt: sql`clock_timestamp() - interval '5 minutes'`,
    },
    {
      message: "long work",
      sequence: 2,
      sessionId: id,
      status: "queued",
      requesterAuth: { carried_from: { turn: "1" } },
    },
  ]);
  return id;
}

/** A queued session whose turns ran 40 minutes today: long work. */
async function longSession(): Promise<string> {
  const id = await queuedSession();
  await db.insert(turns).values({
    message: "earlier",
    sequence: 0,
    sessionId: id,
    status: "completed",
    startedAt: sql`clock_timestamp() - interval '50 minutes'`,
    endedAt: sql`clock_timestamp() - interval '10 minutes'`,
  });
  return id;
}

describe("a turn carried back after a yield, whose Pod never places", () => {
  test("2 slots: a long session in line takes the free slot at once while the carrier waits for room in the other, and keeps it when the carrier's slot comes back", async () => {
    const backend = new PinnedRoomBackend();
    const x = await carrierOfYield();
    backend.pinned.add(x);
    await planLaunchFor(db, x);
    expect(
      (await store.inspectDemand({ limit: 5 })).waiting.find(
        (w) => w.sessionId === x,
      )?.carriesYield,
    ).toBe(true);
    await pass(backend, 2);
    expect(await heldLaunch(x)).toBeDefined();
    const l = await longSession();

    // Long work in both slots: no count of it holds L back.
    await pass(backend, 2);
    expect(await heldLaunch(l)).toBeDefined();
    await age(x, "15 minutes 1 second");
    expect((await pass(backend, 2)).slotsReturnedForRoom).toHaveLength(1);
    expect(await heldLaunch(l)).toBeDefined();
    expect(await launchesOf(l)).toHaveLength(1);
    expect(
      await db
        .select({ status: turns.status })
        .from(turns)
        .where(and(eq(turns.sessionId, x), eq(turns.sequence, 2))),
    ).toEqual([{ status: "queued" }]);
    expect(summaries.flatMap((s) => s.failedLaunches)).toEqual([]);
    expect(logged.filter((e) => e.level === "error")).toEqual([]);
  }, 120_000);
});

describe("one slot, a short session whose Pod never places, long work in line", () => {
  /** X held the slot fifteen minutes for room and just gave it back. */
  async function gaveItBack(sameOwner: boolean) {
    const backend = new PinnedRoomBackend();
    const x = await queuedSession();
    backend.pinned.add(x);
    await pass(backend);
    expect(await heldLaunch(x)).toBeDefined();
    const l = await longSession();
    if (sameOwner) {
      await client.query(
        `UPDATE turns SET queue_owner = 'agent:shared'
          WHERE session_id = ANY($1) AND status = 'queued'`,
        [[x, l]],
      );
    }
    await pass(backend);
    expect(await heldLaunch(l)).toBeUndefined();
    await age(x, "15 minutes 1 second");
    expect((await pass(backend)).slotsReturnedForRoom).toHaveLength(1);
    return { backend, x, l };
  }

  test("another owner's long session takes the slot X gave back, and X does not take it again while marked", async () => {
    const { backend, x, l } = await gaveItBack(false);
    for (let i = 0; i < 4; i += 1) await pass(backend);
    expect(await heldLaunch(l)).toBeDefined();
    expect(await heldLaunch(x)).toBeUndefined();
    expect(await launchesOf(x)).toHaveLength(1);
    expect(await launchesOf(l)).toHaveLength(1);
  }, 120_000);

  test("the same owner's long session takes it too: the line is read in the order it is picked in", async () => {
    const { backend, x, l } = await gaveItBack(true);
    for (let i = 0; i < 4; i += 1) await pass(backend);
    expect(await heldLaunch(l)).toBeDefined();
    expect(await heldLaunch(x)).toBeUndefined();
    expect(await launchesOf(x)).toHaveLength(1);
  }, 120_000);

  test("once the mark is gone X is ahead of long work again: it takes the slot L's worker gives back, not the long session behind it", async () => {
    const { backend, x, l } = await gaveItBack(false);
    await passUntil(backend, async () => (await heldLaunch(l)) !== undefined);
    const l2 = await longSession();
    await windowGoesBy(x);
    const held = await heldLaunch(l);
    if (!held) throw new Error("L holds nothing");
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, held.executionId));
    await db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, l));
    await passUntil(backend, async () => (await heldLaunch(x)) !== undefined);
    expect(await heldLaunch(l2)).toBeUndefined();
    expect(await launchesOf(x)).toHaveLength(2);
  }, 120_000);
});

describe("LINE_ORDER", () => {
  test("gives lineOrderOf's answer for every long_work, carries_yield and returned_for_room, a null returned_for_room as never returned", async () => {
    const cells = [true, false].flatMap((long) =>
      [true, false].flatMap((carriesYield) =>
        [true, false, null].map((returnedForRoom) => ({
          long,
          carriesYield,
          returnedForRoom,
        })),
      ),
    );
    const rows = await db.execute<{ order: number }>(sql`
      SELECT ${LINE_ORDER} AS "order"
      FROM (VALUES ${sql.join(
        cells.map(
          (c, i) =>
            sql`(${i}::int, ${c.long}::boolean, ${c.carriesYield}::boolean, ${c.returnedForRoom}::boolean)`,
        ),
        sql`, `,
      )}) AS cell(i, long_work, carries_yield, returned_for_room)
      ORDER BY i`);
    expect(rows.rows.map((row) => Number(row.order))).toEqual(
      cells.map((c) =>
        lineOrderOf({
          long: c.long,
          carriesYield: c.carriesYield,
          returnedForRoom: c.returnedForRoom === true,
        }),
      ),
    );
  });
});

/** A turn of `sessionId`'s claimed worker that has run `minutes`. */
async function runningTurnFor(sessionId: string, minutes: number) {
  const launch = await heldLaunch(sessionId);
  if (!launch?.claimedAttemptId) throw new Error("not claimed");
  const [last] = await db
    .select({ sequence: sql<number>`max(${turns.sequence})::int` })
    .from(turns)
    .where(eq(turns.sessionId, sessionId));
  await db.insert(turns).values({
    message: "long work",
    sequence: (last?.sequence ?? 0) + 1,
    sessionId,
    status: "running",
    attemptId: launch.claimedAttemptId,
    startedAt: sql`clock_timestamp() - ${`${minutes} minutes`}::interval`,
  });
  await db
    .update(attempts)
    .set({ state: "running" })
    .where(eq(attempts.id, launch.claimedAttemptId));
}

describe("a session whose last launch gave its slot back for room, beside another owner's turn past the yield time", () => {
  test("1 slot: no yield is asked for it until fifteen minutes from its return, then one is", async () => {
    const backend = new PinnedRoomBackend();
    const x = await queuedSession();
    backend.pinned.add(x);
    await pass(backend);
    const y = await queuedSession();
    await pass(backend);
    await age(x, "15 minutes 1 second");
    expect((await pass(backend)).slotsReturnedForRoom).toHaveLength(1);
    await passUntil(backend, async () => (await heldLaunch(y)) !== undefined);
    expect(await worker(backend, y)).toBe(true);
    await runningTurnFor(y, 31);
    // Five minutes from the return: past the hold time, within the mark.
    await client.query(
      `UPDATE worker_launches
         SET slot_released_at = slot_released_at - interval '5 minutes',
             slot_reserved_at = slot_reserved_at - interval '5 minutes'
       WHERE session_id = $1 AND slot_released_at IS NOT NULL`,
      [x],
    );
    await planLaunchFor(db, x);
    const marked = await store.inspectDemand({ limit: 5 });
    expect(marked.waiting.find((w) => w.sessionId === x)?.returnedForRoom).toBe(
      true,
    );
    expect((await pass(backend)).yieldsRequested).toHaveLength(0);

    await windowGoesBy(x);
    // Its turn got in line as the window began, as the slot times say; a
    // short session asks a yield only once it waited past ten seconds.
    await client.query(
      `UPDATE turns
          SET queue_since = COALESCE(queue_since, created_at)
            - interval '20 minutes 1 second'
        WHERE session_id = $1 AND status = 'queued'`,
      [x],
    );
    expect((await pass(backend)).yieldsRequested).toHaveLength(1);
    expect(logged.filter((e) => e.level === "error")).toEqual([]);
  }, 60_000);
});

describe("a short session beside another owner's turn past the yield time, the scheduler's clock seconds off the database's", () => {
  test("1 slot: eight seconds in line asks no yield, twelve asks one, whether the scheduler runs five seconds ahead or behind", async () => {
    const backend = new PinnedRoomBackend();
    const y = await queuedSession();
    await passUntil(backend, async () => (await heldLaunch(y)) !== undefined);
    expect(await worker(backend, y)).toBe(true);
    await runningTurnFor(y, 31);
    const x = await queuedSession();
    const inLine = (interval: string) =>
      client.query(
        `UPDATE turns SET queue_since = clock_timestamp() - $1::interval
          WHERE session_id = $2 AND status = 'queued'`,
        [interval, x],
      );
    const off = (ms: number) => () => new Date(Date.now() + ms);

    await inLine("8 seconds");
    for (const skewMs of [5_000, -5_000, 0]) {
      expect(
        (await pass(backend, 1, off(skewMs))).yieldsRequested,
      ).toHaveLength(0);
    }
    await inLine("12 seconds");
    expect((await pass(backend, 1, off(-5_000))).yieldsRequested).toHaveLength(
      1,
    );
    expect(logged.filter((e) => e.level === "error")).toEqual([]);
  }, 60_000);
});
