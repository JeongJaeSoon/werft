import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  runScheduler,
  type SchedulerLogger,
  type SchedulerRunSummary,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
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
import { sessionPinColumns } from "../testing/spec-pins.ts";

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
    await intent.issueBootstrapNonce();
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

const logged: Array<{ level: string; message: string }> = [];
const logger: SchedulerLogger = {
  error: (message) => logged.push({ level: "error", message }),
  info: (message) => logged.push({ level: "info", message }),
  warn: (message) => logged.push({ level: "warn", message }),
};

const summaries: SchedulerRunSummary[] = [];

async function pass(backend: ExecutionBackend): Promise<SchedulerRunSummary> {
  const summary = await runScheduler({
    backend,
    image: "worker:test",
    logger,
    resources: RESOURCES,
    slotLimit: 1,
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
