import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  hashWorkerToken,
  type LaunchIntent,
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
  checkpoints,
  events,
  executions,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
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
): Promise<SchedulerRunSummary> {
  const summary = await runScheduler({
    backend,
    image: "worker:test",
    logger,
    resources: RESOURCES,
    slotLimit,
    store,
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
) {
  for (let i = 0; i < most; i += 1) {
    if (await done()) return;
    await pass(backend);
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

    // The session behind it gives the slot up in turn: the stuck one is
    // next in line, and is tried again on a new launch.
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
 * `slots` slots; X's Pod never places, Y's always does. Y gets an input at
 * the start of each of 96 fifteen-minute windows once its last one ran, its
 * worker idle in between. What Y's inputs waited, in windows, after X first
 * gave its slot back, and the idle stops asked for anyone.
 */
async function aDayBesideAStuckSession(slots: number) {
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
  for (let window = 0; window < 96; window += 1) {
    if (!pending) {
      await input(y);
      pending = true;
      came = window;
      counted = firstReturn !== undefined;
    }
    await passes(4, window);
    await client.query(
      `UPDATE worker_launches
         SET capacity_wait_since = capacity_wait_since - interval '15 minutes 1 second',
             slot_reserved_at = slot_reserved_at - interval '15 minutes 1 second'
       WHERE session_id = $1 AND slot_released_at IS NULL
         AND capacity_wait_since IS NOT NULL`,
      [x],
    );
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
    nodeStopsAfterReturn: stopsFor("node_capacity", firstReturn),
    slotStops: stopsFor("slot_pressure"),
    yLaunches: (await launchesOf(y)).length,
    xLaunches: (await launchesOf(x)).length,
  };
}

describe("a session whose last launch gave its slot back for room, a day beside a session that runs", () => {
  async function besideFreeSlots(slots: number) {
    const day = await aDayBesideAStuckSession(slots);
    expect(day.nodeStopsAfterReturn).toBe(0);
    expect(day.slotStops).toBe(0);
    expect(day.waitedAfterReturn.length).toBeGreaterThanOrEqual(94);
    expect(day.waitedAfterReturn.filter((w) => w > 0)).toEqual([]);
    // Stopped at most once, while the first launch still asked for room.
    expect(day.yLaunches).toBeLessThanOrEqual(2);
    expect(day.xLaunches).toBeGreaterThanOrEqual(90);
    await untouched(day.x, "active");
    expect(logged.filter((l) => l.level === "error")).toEqual([]);
  }

  test("2 slots: it is tried again in the free slot every window and never asks the idle worker to go, so the other session's inputs never wait", async () => {
    await besideFreeSlots(2);
  }, 300_000);

  test("3 slots: it is tried again in the free slot every window and never asks the idle worker to go, so the other session's inputs never wait", async () => {
    await besideFreeSlots(3);
  }, 300_000);

  test("1 slot: the idle worker keeps it, so the other session's inputs never wait, and the stuck one launches again once that worker ends on its own", async () => {
    const day = await aDayBesideAStuckSession(1);
    expect(day.nodeStopsAfterReturn).toBe(0);
    expect(day.slotStops).toBe(0);
    expect(day.waitedAfterReturn.length).toBeGreaterThanOrEqual(94);
    expect(day.waitedAfterReturn.filter((w) => w > 0)).toEqual([]);
    expect(day.yLaunches).toBe(1);
    expect(day.xLaunches).toBe(1);
    await untouched(day.x, "active");

    // Its idle time over, Y's worker goes; X is next in line.
    const held = await heldLaunch(day.y);
    if (!held) throw new Error("Y holds nothing");
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, held.executionId));
    await passUntil(
      day.backend,
      async () => (await heldLaunch(day.x)) !== undefined,
    );
    expect(await launchesOf(day.x)).toHaveLength(2);
    expect(logged.filter((l) => l.level === "error")).toEqual([]);
  }, 300_000);
});
