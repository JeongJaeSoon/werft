import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  parseSessionId,
  TURN_RAN_LONG_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
  TURN_WORKER_DRAINED_REASON,
} from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type ExecutionBackend,
  entrustedSeats,
  launchNonceFingerprint,
  lineOrderOf,
  planLaunches,
  reclaimWorkspaces,
  SEAT_RULES,
  type WorkspaceTtls,
  yieldsWanted,
} from "@werft-ai/platform";
import { restoreRefusedReason } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, inArray } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  checkpoints,
  events,
  executions,
  launchPlans,
  queueMessages,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  workerLaunches,
} from "../schema.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import { planLaunchFor, TEST_QUEUE, waitingIds } from "../testing/launches.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let logSink: MemoryLogSink;
const NOW = new Date("2026-09-22T00:00:00Z");
/** What the scheduler pins a launch to; the store only keeps it. */
const SPEC = {
  image: "sha256:worker",
  queue: TEST_QUEUE,
  resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 },
};
const DAY_MS = 24 * 60 * 60 * 1_000;
const DAY = { stoppedTtlMs: DAY_MS };
/** Half an hour: a turn that ran it is long work by far. */
const RAN_LONG_S = 1_800;

async function insertUnassigned(
  overrides: Partial<typeof sessions.$inferInsert> = {},
): Promise<string> {
  const id = overrides.id ?? crypto.randomUUID();
  await db.insert(sessions).values({
    id,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    branch: `session/${id}`,
    ...overrides,
  });
  await db.insert(unassignedSessions).values({ sessionId: id });
  // Only a session with a plan that launches is in the line.
  await planLaunchFor(db, id);
  return id;
}

/** A launch that predates the intent columns: registered, never relaunchable. */
async function seedLaunch(
  executionId: string,
  sessionId: string,
  backend: string,
): Promise<void> {
  await db.insert(executions).values({
    backend,
    desiredState: "running",
    generation: 1,
    id: executionId,
    observedState: "running",
    sessionId,
  });
  await db.insert(workerLaunches).values({
    backend,
    executionId,
    generation: 1,
    sessionId,
  });
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  logSink = new MemoryLogSink();
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => {
        const result = await client.query<Record<string, unknown>>(text);
        return { rows: result.rows };
      },
      release: () => undefined,
      // One in-process session: its connection never drops.
      on: () => undefined,
      off: () => undefined,
    }),
    logger: new StructuredLogger({ sinks: [logSink] }),
  });
});

afterEach(async () => {
  await client.close();
});

describe("the runtime a launch is reserved to run in", () => {
  const reserve = async (runtime?: "default" | "standard" | "highest") =>
    store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      ...(runtime === undefined ? {} : { runtime }),
      sessionId: await insertUnassigned(),
      slotLimit: 10,
    });

  test.each(["default", "standard", "highest"] as const)(
    "a launch reserved for %s keeps it on its row and in what is listed of it",
    async (runtime) => {
      const reserved = await reserve(runtime);
      expect(reserved?.runtime).toBe(runtime);
      const [row] = await db
        .select({ runtime: workerLaunches.runtime })
        .from(workerLaunches);
      expect(row?.runtime).toBe(runtime);
      const [listed] = await store.listActiveExecutions("local_docker");
      expect(listed?.runtime).toBe(runtime);
    },
  );

  test("a launch reserved without one has none, and is listed with none", async () => {
    const reserved = await reserve();
    expect(reserved?.runtime).toBeNull();
    const [row] = await db
      .select({ runtime: workerLaunches.runtime })
      .from(workerLaunches);
    expect(row?.runtime).toBeNull();
    const [listed] = await store.listActiveExecutions("local_docker");
    expect(listed?.runtime).toBeNull();
  });

  test("a launch from before the column was kept is listed with none", async () => {
    await seedLaunch("exec-old", await insertUnassigned(), "local_docker");
    const [listed] = await store.listActiveExecutions("local_docker");
    expect(listed?.runtime).toBeNull();
  });

  test.each(["microvm", "Standard", ""])(
    "the table refuses %j as a runtime",
    async (runtime) => {
      const reserved = await reserve("standard");
      if (!reserved) throw new Error("no launch");
      const write = async () => {
        await db
          .update(workerLaunches)
          .set({ runtime })
          .where(eq(workerLaunches.executionId, reserved.executionId));
      };
      await expect(write()).rejects.toMatchObject({
        cause: {
          message: expect.stringContaining("worker_launches_runtime_check"),
        },
      });
    },
  );

  test("a row that holds a runtime this host does not know fails to list, rather than run in another", async () => {
    const reserved = await reserve("standard");
    if (!reserved) throw new Error("no launch");
    await client.exec(
      "ALTER TABLE worker_launches DROP CONSTRAINT worker_launches_runtime_check",
    );
    await db
      .update(workerLaunches)
      .set({ runtime: "microvm" })
      .where(eq(workerLaunches.executionId, reserved.executionId));
    await expect(store.listActiveExecutions("local_docker")).rejects.toThrow(
      "worker_launches.runtime holds unknown value microvm",
    );
  });
});

describe("PostgresSchedulerStore", () => {
  test("reserveLaunch commits one intent per session and refuses a second live one", async () => {
    const sessionId = await insertUnassigned();
    const first = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    expect(first).toMatchObject({
      generation: 1,
      queueOwner: SPEC.queue.owner,
      sessionId,
    });
    expect(first?.executionId).toMatch(/^exec-[0-9a-f-]{36}$/);

    const second = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    expect(second).toBeNull();

    const rows = await db
      .select()
      .from(executions)
      .where(eq(executions.sessionId, sessionId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      backend: "local_docker",
      desiredState: "running",
      generation: 1,
      launchOperationId: first?.operationId,
      observedState: "pending",
      providerRef: null,
    });
    // The same transaction registered the launch: one row, one slot, and no
    // credential until a container is created for it.
    const launches = await db.select().from(workerLaunches);
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({
      backend: "local_docker",
      claimedAttemptId: null,
      executionId: first?.executionId,
      generation: 1,
      nonceExpiresAt: null,
      nonceHash: null,
      partition: "default",
      sessionId,
      slotReleasedAt: null,
    });
    const [session] = await db
      .select({ executionId: sessions.executionId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.executionId).toBe(first?.executionId ?? "");
    // The signal stays until a worker claims the session.
    expect(await db.select().from(unassignedSessions)).toHaveLength(1);
  });

  test("a new generation follows a terminated one", async () => {
    const sessionId = await insertUnassigned();
    const first = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!first) throw new Error("no intent");
    await store.confirmExecutionGone(first.executionId, NOW, null);
    const second = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    expect(second).toMatchObject({ generation: 2, sessionId });
    expect(second?.operationId).not.toBe(first.operationId);
    expect(second?.executionId).not.toBe(first.executionId);
  });

  // A forked session's row: no execution yet, and the generation its copied
  // transcript parts end at.
  test("a session whose row starts past its executions launches past the row, then follows its executions", async () => {
    const sessionId = await insertUnassigned({ executionGeneration: 5 });
    const reserve = () =>
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });

    const first = await reserve();
    if (!first) throw new Error("no intent");
    expect(first).toMatchObject({ generation: 6, sessionId });

    // The row still says 5: only a claim moves it.
    await store.confirmExecutionGone(first.executionId, NOW, null);
    expect(await reserve()).toMatchObject({ generation: 7, sessionId });
  });

  test("reserveLaunch stamps the launch on the database clock, not the scheduler's", async () => {
    const sessionId = await insertUnassigned();
    const before = Date.now();
    const reserved = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    const [launch] = await db
      .select({ createdAt: workerLaunches.createdAt })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, reserved?.executionId ?? ""));
    // NOW is months behind: a launch stamped by the scheduler's clock reads it.
    expect(launch?.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    expect(launch?.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);
  });

  test("reserveLaunch refuses sessions that are not signalled or not admission-active", async () => {
    const paused = await insertUnassigned({ admissionState: "paused" });
    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId: paused,
        slotLimit: 10,
      }),
    ).toBeNull();

    const claimed = await insertUnassigned();
    await db
      .delete(unassignedSessions)
      .where(eq(unassignedSessions.sessionId, claimed));
    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId: claimed,
        slotLimit: 10,
      }),
    ).toBeNull();

    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId: crypto.randomUUID(),
        slotLimit: 10,
      }),
    ).toBeNull();
  });

  test("inspectDemand reads each waiting session's place in line and counts live executions", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 4; i += 1) ids.push(await insertUnassigned());
    const signaled = new Date("2026-09-21T00:00:00Z");
    await db
      .update(unassignedSessions)
      .set({ signaledAt: signaled })
      .where(eq(unassignedSessions.sessionId, ids[3] ?? ""));
    await insertUnassigned({ admissionState: "stopping" });

    const launched = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: ids[0] ?? "",
      slotLimit: 10,
    });
    if (!launched) throw new Error("no intent");

    const demand = await store.inspectDemand({ limit: 10 });
    expect(demand.activeExecutionCount).toBe(1);
    expect(waitingIds(demand).sort()).toEqual(
      [ids[1] ?? "", ids[2] ?? "", ids[3] ?? ""].sort(),
    );
    // No turn queued: the session is its own owner, from chat, in line
    // since it was signalled.
    const [own] = demand.waiting.filter((w) => w.sessionId === ids[3]);
    expect<Record<string, unknown>>({ ...own }).toEqual({
      sessionId: ids[3] ?? "",
      owner: `session:${ids[3]}`,
      source: "chat",
      since: signaled,
      releasedAt: null,
      waitedMs: expect.any(Number),
      long: false,
      returnedForRoom: false,
    });
    expect(demand.truncated).toBe(false);

    // The next page past sessions a pass already went through.
    expect(
      waitingIds(
        await store.inspectDemand({
          limit: 10,
          excluding: [ids[1] ?? "", ids[2] ?? ""],
        }),
      ),
    ).toEqual([ids[3] ?? ""]);
    expect(await store.inspectDemand({ limit: 0 })).toEqual({
      activeExecutionCount: 1,
      waiting: [],
      owners: [],
      truncated: false,
      warm: 0,
      warmStanding: 0,
    });

    // Recording the exit is not releasing the slot; only confirming it is.
    await store.recordObservation(launched, {
      found: true,
      observedAt: NOW,
      providerRef: "ctr",
      state: "terminated",
    });
    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(1);

    await store.confirmExecutionGone(launched.executionId, NOW, null);
    const after = await store.inspectDemand({ limit: 10 });
    expect(after.activeExecutionCount).toBe(0);
    // Back in line, and the line knows when it gave its slot back.
    const [back] = after.waiting.filter((w) => w.sessionId === ids[0]);
    expect(back?.releasedAt).toBeInstanceOf(Date);
  });

  test("inspectDemand reads a session's wait on the database clock, from the later of its place in line and its last slot return", async () => {
    const id = await insertUnassigned();
    const launched = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: id,
      slotLimit: 10,
    });
    if (!launched) throw new Error("no intent");
    await store.confirmExecutionGone(launched.executionId, NOW, null);
    const waitedMs = async (inLine: string, returned: string) => {
      await client.query(
        `UPDATE unassigned_sessions
            SET signaled_at = clock_timestamp() - $1::interval
          WHERE session_id = $2`,
        [inLine, id],
      );
      await client.query(
        `UPDATE worker_launches
            SET slot_released_at = clock_timestamp() - $1::interval
          WHERE session_id = $2`,
        [returned, id],
      );
      const before = Date.now();
      const demand = await store.inspectDemand({ limit: 10 });
      const ranMs = Date.now() - before;
      const [own] = demand.waiting.filter((w) => w.sessionId === id);
      return { ms: own?.waitedMs ?? Number.NaN, ranMs };
    };
    for (const [inLine, returned, fromMs] of [
      ["1 hour", "5 seconds", 5_000],
      ["10.001 seconds", "1 hour", 10_001],
      ["9.999 seconds", "1 hour", 9_999],
    ] as const) {
      const { ms, ranMs } = await waitedMs(inLine, returned);
      expect(ms).toBeGreaterThanOrEqual(fromMs);
      expect(ms).toBeLessThan(fromMs + ranMs + 1_000);
    }
  });

  test("confirmExecutionGone emits the terminate result through the scheduler store logger", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const controlId = crypto.randomUUID();
    await db
      .update(sessions)
      .set({ admissionState: "stopping" })
      .where(eq(sessions.id, sessionId));
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, intent.executionId));
    await db.insert(receipts).values({
      id: controlId,
      ownerId: "owner-a",
      operation: "terminate",
      targetRef: { session_id: sessionId },
      createdAt: new Date(NOW.getTime() - 1_000),
    });

    await store.confirmExecutionGone(intent.executionId, NOW, null);

    expect(logSink.records).toContainEqual(
      expect.objectContaining({
        event: "control.result",
        session_id: sessionId,
        fields: expect.objectContaining({
          control_id: controlId,
          operation: "terminate",
          outcome: "succeeded",
          reason_code: "execution_gone",
        }),
      }),
    );
  });

  test("listActiveExecutions returns open launches and, for this backend, ones without an intent", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const foreign = await insertUnassigned();
    await seedLaunch("exec-other", foreign, "kubernetes");
    const legacySession = await insertUnassigned();
    await seedLaunch("exec-legacy", legacySession, "local_docker");
    // An executions row nobody registered is not in the ledger at all: its
    // resource has no launch, so the pass reclaims it as an orphan instead.
    const strandedSession = await insertUnassigned();
    await db.insert(executions).values({
      backend: "local_docker",
      desiredState: "running",
      generation: 1,
      id: "exec-stranded",
      observedState: "running",
      sessionId: strandedSession,
    });

    const active = await store.listActiveExecutions("local_docker");
    expect(active).toEqual([
      {
        afterRoomReturn: false,
        backend: "local_docker",
        capacityWaitSince: null,
        claimed: false,
        desiredState: "running",
        docker: false,
        executionId: intent.executionId,
        generation: 1,
        // Handed back exactly as the reservation stored it.
        image: SPEC.image,
        launchAttempts: 0,
        launchFailureCount: 0,
        launchRetryAt: null,
        launchRetryDue: true,
        nonceExpired: false,
        nonceExpiresAt: null,
        nonceFingerprint: null,
        observedAt: null,
        observedState: "pending",
        operationId: intent.operationId,
        pendingReplacement: null,
        providerRef: null,
        // Whose share it was reserved for, as a relaunch ranks its worker.
        queueOwner: SPEC.queue.owner,
        replacementCount: 0,
        resources: SPEC.resources,
        // Reserved without one here: none, which runs standard.
        runtime: null,
        sessionId,
      },
      {
        afterRoomReturn: false,
        backend: "local_docker",
        capacityWaitSince: null,
        claimed: false,
        desiredState: "running",
        docker: false,
        executionId: "exec-legacy",
        generation: 1,
        image: null,
        launchAttempts: 0,
        launchFailureCount: 0,
        launchRetryAt: null,
        launchRetryDue: true,
        nonceExpired: false,
        nonceExpiresAt: null,
        nonceFingerprint: null,
        observedAt: null,
        observedState: "running",
        operationId: null,
        pendingReplacement: null,
        providerRef: null,
        queueOwner: null,
        replacementCount: 0,
        resources: null,
        runtime: null,
        sessionId: legacySession,
      },
    ]);
    // Where the provider looks for it is what its own plan says.
    const [plan] = await db
      .insert(launchPlans)
      .values({
        sessionId,
        workerLaunchId: intent.executionId,
        outcome: "launch",
        level: "highest",
        runtime: "highest",
        decidedBy: "installation",
        installedStandard: true,
        installedHighest: true,
        installedDocker: true,
        dockerRequested: true,
        dockerPolicy: "repository",
        docker: true,
      })
      .returning({ id: launchPlans.id });
    await db
      .update(workerLaunches)
      .set({ planId: plan?.id ?? null })
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(
      (await store.listActiveExecutions("local_docker")).map((row) => [
        row.executionId,
        row.docker,
      ]),
    ).toEqual([
      [intent.executionId, true],
      ["exec-legacy", false],
    ]);
    // Three launches hold slots; the stranded executions row holds none.
    expect((await store.inspectDemand({ limit: 1 })).activeExecutionCount).toBe(
      3,
    );
  });

  test("another backend's intent is not ours", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "kubernetes",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    expect(await store.listActiveExecutions("local_docker")).toEqual([]);
    expect(await store.filterKnown([intent], "local_docker")).toEqual([]);
    expect(await store.filterKnown([intent], "kubernetes")).toEqual([intent]);
  });

  test("recordObservation updates state, time and provider ref for the exact generation", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const at = new Date("2026-09-22T00:01:00Z");
    await store.recordObservation(intent, {
      found: true,
      observedAt: at,
      providerRef: "ctr-abc",
      state: "running",
    });
    await store.recordObservation(
      { ...intent, generation: 9 },
      { found: false, observedAt: at, providerRef: null, state: "unknown" },
    );
    const [row] = await db
      .select()
      .from(executions)
      .where(eq(executions.id, intent.executionId));
    expect(row).toMatchObject({
      observedAt: at,
      observedState: "running",
      providerRef: "ctr-abc",
    });

    // A not-found observation keeps the last provider ref for the audit trail.
    await store.recordObservation(intent, {
      found: false,
      observedAt: at,
      providerRef: null,
      state: "unknown",
    });
    const [again] = await db
      .select({
        providerRef: executions.providerRef,
        state: executions.observedState,
      })
      .from(executions)
      .where(eq(executions.id, intent.executionId));
    expect(again).toEqual({ providerRef: "ctr-abc", state: "unknown" });
  });

  test("recordStillRunning moves the observation time of the listed launches still recorded running, and of no other row", async () => {
    for (const executionId of ["exec-a", "exec-b", "exec-c", "exec-d"]) {
      await seedLaunch(executionId, await insertUnassigned(), "local_docker");
    }
    // A kill went out to it after the listing that called it running.
    await db
      .update(executions)
      .set({ observedState: "terminating" })
      .where(eq(executions.id, "exec-b"));
    const at = new Date("2026-09-22T00:01:00Z");

    await store.recordStillRunning(
      [
        { executionId: "exec-a", generation: 1 },
        { executionId: "exec-b", generation: 1 },
        // Another generation than the row's, and a row that does not exist.
        { executionId: "exec-c", generation: 9 },
        { executionId: "exec-gone", generation: 1 },
      ],
      at,
    );
    await store.recordStillRunning([], new Date("2026-09-22T00:02:00Z"));

    expect(
      await db
        .select({
          id: executions.id,
          observedAt: executions.observedAt,
          observedState: executions.observedState,
          providerRef: executions.providerRef,
        })
        .from(executions)
        .orderBy(asc(executions.id)),
    ).toEqual([
      {
        id: "exec-a",
        observedAt: at,
        observedState: "running",
        providerRef: null,
      },
      {
        id: "exec-b",
        observedAt: null,
        observedState: "terminating",
        providerRef: null,
      },
      {
        id: "exec-c",
        observedAt: null,
        observedState: "running",
        providerRef: null,
      },
      // Not listed.
      {
        id: "exec-d",
        observedAt: null,
        observedState: "running",
        providerRef: null,
      },
    ]);
  });

  test("listKillRequests names the open launches of the backend that were asked to go", async () => {
    await seedLaunch("exec-a", await insertUnassigned(), "local_docker");
    await seedLaunch("exec-b", await insertUnassigned(), "local_docker");
    await seedLaunch("exec-c", await insertUnassigned(), "kubernetes");
    await seedLaunch("exec-d", await insertUnassigned(), "local_docker");
    expect(await store.listKillRequests("local_docker")).toEqual([]);

    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(inArray(executions.id, ["exec-a", "exec-c", "exec-d"]));
    // Confirmed gone already: its slot is back, and nothing is left to kill.
    await db
      .update(workerLaunches)
      .set({ slotReleasedAt: NOW })
      .where(eq(workerLaunches.executionId, "exec-d"));

    expect(await store.listKillRequests("local_docker")).toEqual([
      { executionId: "exec-a", generation: 1 },
    ]);
    expect(await store.listKillRequests("kubernetes")).toEqual([
      { executionId: "exec-c", generation: 1 },
    ]);
  });

  test("reserveLaunch refuses once open launches reach the slot limit", async () => {
    const a = await insertUnassigned();
    const b = await insertUnassigned();
    const first = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: a,
      slotLimit: 1,
    });
    expect(first).not.toBeNull();
    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId: b,
        slotLimit: 1,
      }),
    ).toBeNull();
    if (!first) throw new Error("no intent");
    await store.confirmExecutionGone(first.executionId, NOW, null);
    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId: b,
        slotLimit: 1,
      }),
    ).not.toBeNull();
  });

  test("reserving and releasing in turn always comes back to zero slots", async () => {
    const reserved = async () =>
      (await store.inspectDemand({ limit: 0 })).activeExecutionCount;
    const sessionId = await insertUnassigned();
    for (let round = 0; round < 4; round += 1) {
      const intent = await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 1,
      });
      if (!intent) throw new Error(`round ${round} reserved nothing`);
      expect(await reserved()).toBe(1);
      // A launch that never came back would be counted twice by anyone
      // keeping a second ledger; with one, the limit of 1 proves it.
      await store.issueBootstrapNonce(intent);
      expect(await reserved()).toBe(1);
      await store.confirmExecutionGone(intent.executionId, NOW, null);
      expect(await reserved()).toBe(0);
    }
  });

  test("issueBootstrapNonce stores only a hash, rotates it, and stops once claimed", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");

    const floor = Date.now();
    const first = await store.issueBootstrapNonce(intent);
    const ceiling = Date.now();
    expect(first).toMatch(/^wln_/);
    const [stored] = await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(stored?.nonceHash).toEqual(sha256(first));
    // The expiry is written on the database clock (PGlite shares this
    // process's), never on a clock the caller passes in.
    const expiresAt = stored?.nonceExpiresAt?.getTime() ?? Number.NaN;
    expect(expiresAt).toBeGreaterThanOrEqual(floor + 600_000);
    expect(expiresAt).toBeLessThanOrEqual(ceiling + 600_000);
    // Nothing anywhere holds the plaintext.
    expect(JSON.stringify(stored)).not.toContain(first);
    // The scheduler reads the expiry back, already judged on the database
    // clock, to decide when a resource that never claimed has to be
    // replaced rather than waited on.
    const [active] = await store.listActiveExecutions("local_docker");
    expect(active?.nonceExpiresAt).toEqual(stored?.nonceExpiresAt ?? null);
    expect(active?.nonceExpired).toBe(false);

    const second = await store.issueBootstrapNonce(intent);
    expect(second).not.toBe(first);
    const [rotated] = await db
      .select({ nonceHash: workerLaunches.nonceHash })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(rotated?.nonceHash).toEqual(sha256(second));

    // A generation that is not this launch's, and a launch whose slot is
    // already back, are both refused.
    await expect(
      store.issueBootstrapNonce({ ...intent, generation: 9 }),
    ).rejects.toThrow("no bootstrap credential was issued");
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    await expect(store.issueBootstrapNonce(intent)).rejects.toThrow(
      "no bootstrap credential was issued",
    );
  });

  test("bootstrapCredentialState follows the stored hash, the claim, and the slot", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    // Reserved, nothing issued: nothing can match.
    expect(await store.bootstrapCredentialState(intent)).toEqual({
      claimed: false,
      fingerprint: null,
    });

    const nonce = await store.issueBootstrapNonce(intent);
    const state = await store.bootstrapCredentialState(intent);
    // The fingerprint is a function of the column alone, so a backend that
    // labels its container with the same function of the plaintext's hash
    // can be judged against the registry without either side holding the
    // plaintext — and the value is neither the plaintext nor the column.
    expect(state).toEqual({
      claimed: false,
      fingerprint: launchNonceFingerprint(sha256(nonce)),
    });
    if (state.claimed) throw new Error("unreachable");
    expect(state.fingerprint).not.toContain(nonce);
    expect(state.fingerprint).not.toBe(
      Buffer.from(sha256(nonce)).toString("hex"),
    );
    // Rotation moves it; the old fingerprint stops matching.
    const rotated = await store.issueBootstrapNonce(intent);
    expect(await store.bootstrapCredentialState(intent)).toEqual({
      claimed: false,
      fingerprint: launchNonceFingerprint(sha256(rotated)),
    });
    // What the scheduler holds a running resource's label against.
    const [active] = await store.listActiveExecutions("local_docker");
    expect(active?.nonceFingerprint).toBe(
      launchNonceFingerprint(sha256(rotated)),
    );
    // Another generation is another launch, and not one the registry holds.
    await expect(
      store.bootstrapCredentialState({ ...intent, generation: 9 }),
    ).rejects.toThrow("released or unknown");

    // Once a worker has bound, the label no longer decides anything.
    await db.insert(attempts).values({
      authRevision: 1,
      executionGeneration: intent.generation,
      executionId: intent.executionId,
      id: "att-state",
      leaseEpoch: 1,
      leaseExpiresAt: NOW,
      sessionId,
      state: "running",
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: "att-state" })
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(await store.bootstrapCredentialState(intent)).toEqual({
      claimed: true,
    });

    // A launch that gave its slot back is not one to replace a resource for.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    await expect(store.bootstrapCredentialState(intent)).rejects.toThrow(
      "released or unknown",
    );
  });

  test("revokeBootstrapNonce shuts the door only while it is still open", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const nonce = await store.issueBootstrapNonce(intent);
    const hashOf = async () => {
      const [row] = await db
        .select({ nonceHash: workerLaunches.nonceHash })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, intent.executionId));
      return row?.nonceHash ?? null;
    };

    // Inside the window there is nothing to revoke: a worker may still be on
    // its way, and the credential it was built with has to keep working.
    expect(await store.revokeBootstrapNonce(intent)).toBe(false);
    expect(await hashOf()).toEqual(sha256(nonce));

    // Expiry is judged on the database clock, so the window is closed by
    // moving the deadline into the past rather than by passing a later time.
    const expired = new Date(Date.now() - 1);
    const expire = async (executionId: string) =>
      db
        .update(workerLaunches)
        .set({ nonceExpiresAt: expired })
        .where(eq(workerLaunches.executionId, executionId));
    await expire(intent.executionId);
    const [listed] = await store.listActiveExecutions("local_docker");
    expect(listed?.nonceExpired).toBe(true);
    expect(await store.revokeBootstrapNonce(intent)).toBe(true);
    expect(await hashOf()).toBeNull();
    // Idempotent on purpose: a teardown that fails after the revoke leaves
    // the launch here, and the next pass has to be able to try again.
    expect(await store.revokeBootstrapNonce(intent)).toBe(true);

    // A claim that committed first wins outright, however stale the expiry.
    const claimed = await insertUnassigned();
    const other = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: claimed,
      slotLimit: 10,
    });
    if (!other) throw new Error("no intent");
    await store.issueBootstrapNonce(other);
    await expire(other.executionId);
    await db.insert(attempts).values({
      authRevision: 1,
      executionGeneration: other.generation,
      executionId: other.executionId,
      id: "att-1",
      leaseEpoch: 1,
      leaseExpiresAt: expired,
      sessionId: claimed,
      state: "running",
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: "att-1" })
      .where(eq(workerLaunches.executionId, other.executionId));
    expect(await store.revokeBootstrapNonce(other)).toBe(false);

    // So does a launch whose slot already went back, and a stale generation.
    expect(await store.revokeBootstrapNonce({ ...intent, generation: 9 })).toBe(
      false,
    );
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await store.revokeBootstrapNonce(intent)).toBe(false);
  });

  test("requestReplacement records the intent, counts it, shuts the door, and refuses a launch that moved on", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    await store.issueBootstrapNonce(intent);
    const launchRow = async () => {
      const [row] = await db
        .select({
          nonceHash: workerLaunches.nonceHash,
          replacementCount: workerLaunches.replacementCount,
          replacementReason: workerLaunches.replacementReason,
        })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, intent.executionId));
      return row;
    };
    const active = async () =>
      (await store.listActiveExecutions("local_docker")).find(
        (row) => row.executionId === intent.executionId,
      );

    expect(await active()).toMatchObject({
      pendingReplacement: null,
      replacementCount: 0,
    });

    expect(await store.requestReplacement(intent, "stale_isolation", 0)).toBe(
      1,
    );
    // The credential the old resource holds matches nothing from here on.
    expect(await launchRow()).toMatchObject({
      nonceHash: null,
      replacementCount: 1,
      replacementReason: "stale_isolation",
    });
    expect(await active()).toMatchObject({
      pendingReplacement: "stale_isolation",
      replacementCount: 1,
    });

    // A request from a stale snapshot — a pass that lost its lock — is
    // refused rather than counted twice.
    expect(
      await store.requestReplacement(intent, "nonce_expired", 0),
    ).toBeNull();
    // Fenced on the credential: the door is shut, so only "no credential"
    // matches; a fingerprint from before the shut is refused.
    expect(
      await store.requestReplacement(
        intent,
        "credential_mismatch",
        1,
        launchNonceFingerprint(new Uint8Array(32)),
      ),
    ).toBeNull();
    expect((await launchRow())?.replacementCount).toBe(1);
    const reissued = await store.issueBootstrapNonce(intent);
    const reissuedFingerprint = launchNonceFingerprint(
      createHash("sha256").update(reissued).digest(),
    );
    expect(
      await store.requestReplacement(intent, "credential_mismatch", 1, null),
    ).toBeNull();
    expect(
      await store.requestReplacement(
        intent,
        "credential_mismatch",
        1,
        reissuedFingerprint,
      ),
    ).toBe(2);
    expect((await launchRow())?.nonceHash).toBeNull();
    // Back to the unfenced path for the rest.
    await store.settleReplacement(intent, 2);
    expect(await active()).toMatchObject({
      pendingReplacement: null,
      replacementCount: 2,
    });
    // A second request counts again and carries the latest reason.
    expect(await store.requestReplacement(intent, "nonce_expired", 2)).toBe(3);
    expect(await active()).toMatchObject({
      pendingReplacement: "nonce_expired",
      replacementCount: 3,
    });

    // Settling clears the reason and keeps the count.
    await store.settleReplacement(intent, 3);
    expect(await active()).toMatchObject({
      pendingReplacement: null,
      replacementCount: 3,
    });

    // A stale generation is not this launch.
    expect(
      await store.requestReplacement(
        { ...intent, generation: 9 },
        "stale_isolation",
        3,
      ),
    ).toBeNull();
    // Neither is one whose slot went back.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(
      await store.requestReplacement(intent, "stale_isolation", 3),
    ).toBeNull();
    expect((await launchRow())?.replacementCount).toBe(3);

    // Nor one that bound a worker: its resource is not to be rebuilt.
    const claimedSession = await insertUnassigned();
    const other = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: claimedSession,
      slotLimit: 10,
    });
    if (!other) throw new Error("no intent");
    const nonce = await store.issueBootstrapNonce(other);
    await db.insert(attempts).values({
      authRevision: 1,
      executionGeneration: other.generation,
      executionId: other.executionId,
      id: "att-replace",
      leaseEpoch: 1,
      leaseExpiresAt: NOW,
      sessionId: claimedSession,
      state: "running",
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: "att-replace" })
      .where(eq(workerLaunches.executionId, other.executionId));
    expect(
      await store.requestReplacement(other, "stale_isolation", 0),
    ).toBeNull();
    const [kept] = await db
      .select({ nonceHash: workerLaunches.nonceHash })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, other.executionId));
    // Refused means untouched: the worker's credential is still there.
    expect(kept?.nonceHash).toEqual(sha256(nonce));
  });

  test("a launch with a pending replacement cannot be confirmed gone until it settles", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const holdsSlot = async () =>
      (await store.listActiveExecutions("local_docker")).some(
        (row) => row.executionId === intent.executionId,
      );

    expect(await store.requestReplacement(intent, "stale_isolation", 0)).toBe(
      1,
    );
    // Someone else — a reconciler that saw the old container exit — reports
    // it gone while the scheduler is between teardown and create. The plan
    // wins: the slot and the session stay with this launch.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await holdsSlot()).toBe(true);
    const [session] = await db
      .select({ executionId: sessions.executionId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session?.executionId).toBe(intent.executionId);

    // Once the rebuilt resource is up, an exit is an exit again.
    await store.settleReplacement(intent, 1);
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await holdsSlot()).toBe(false);
  });

  test("confirmExecutionGone with another incarnation is a no-op", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const incarnationOf = (nonce: string | null) => ({
      nonceFingerprint:
        nonce === null ? null : launchNonceFingerprint(sha256(nonce)),
    });
    const holdsSlot = async () =>
      (await store.listActiveExecutions("local_docker")).some(
        (row) => row.executionId === intent.executionId,
      );
    const boundSession = async () =>
      (
        await db
          .select({ executionId: sessions.executionId })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
      )[0]?.executionId;

    // The resource a stale pass watched go, then the replacement another
    // pass created for the same launch, whose worker bound.
    const old = await store.issueBootstrapNonce(intent);
    const current = await store.issueBootstrapNonce(intent);
    await db.insert(attempts).values({
      authRevision: 1,
      executionGeneration: intent.generation,
      executionId: intent.executionId,
      id: "att-current",
      leaseEpoch: 1,
      leaseExpiresAt: NOW,
      sessionId,
      state: "running",
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: "att-current" })
      .where(eq(workerLaunches.executionId, intent.executionId));

    for (const seen of [incarnationOf(old), incarnationOf(null)]) {
      expect(
        await store.confirmExecutionGone(intent.executionId, NOW, seen),
      ).toBe("superseded");
      expect(await holdsSlot()).toBe(true);
      expect(await boundSession()).toBe(intent.executionId);
      const [attempt] = await db
        .select({ state: attempts.state })
        .from(attempts)
        .where(eq(attempts.id, "att-current"));
      expect(attempt?.state).toBe("running");
    }
    // An unknown launch names no incarnation at all.
    expect(
      await store.confirmExecutionGone("exec-unknown", NOW, incarnationOf(old)),
    ).toBe("superseded");

    // The claim kept the credential, so the incarnation the worker bound on
    // is still the launch's and its exit is an exit.
    expect(
      await store.confirmExecutionGone(
        intent.executionId,
        NOW,
        incarnationOf(current),
      ),
    ).toBe("confirmed");
    expect(await holdsSlot()).toBe(false);
    expect(await boundSession()).toBeNull();
  });

  test("a row-read incarnation also carries the claim it showed", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    // A pass read the launch unclaimed with this credential and saw no
    // resource; the create that issued it then built one and its worker
    // bound. The fingerprint alone still matches.
    const nonce = await store.issueBootstrapNonce(intent);
    const seen = {
      claimed: false,
      nonceFingerprint: launchNonceFingerprint(sha256(nonce)),
    };
    await db.insert(attempts).values({
      authRevision: 1,
      executionGeneration: intent.generation,
      executionId: intent.executionId,
      id: "att-late",
      leaseEpoch: 1,
      leaseExpiresAt: NOW,
      sessionId,
      state: "running",
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: "att-late" })
      .where(eq(workerLaunches.executionId, intent.executionId));

    expect(
      await store.confirmExecutionGone(intent.executionId, NOW, seen),
    ).toBe("superseded");
    expect(await store.listActiveExecutions("local_docker")).toHaveLength(1);
    expect(
      await store.confirmExecutionGone(intent.executionId, NOW, {
        ...seen,
        claimed: true,
      }),
    ).toBe("confirmed");
    expect(await store.listActiveExecutions("local_docker")).toEqual([]);
  });

  test("a launch asked to go is killed, never rebuilt or held for a rebuild", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    await store.issueBootstrapNonce(intent);
    // A replacement recorded, and then a terminate: the kill must be able
    // to confirm the resource gone although the reason is still set.
    expect(await store.requestReplacement(intent, "stale_isolation", 0)).toBe(
      1,
    );
    await db
      .update(executions)
      .set({ desiredState: "terminated" })
      .where(eq(executions.id, intent.executionId));
    // And a replacement asked for after the terminate is refused outright.
    await store.settleReplacement(intent, 1);
    expect(
      await store.requestReplacement(intent, "stale_isolation", 1),
    ).toBeNull();
    const [launch] = await db
      .select({ reason: workerLaunches.replacementReason })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(launch?.reason).toBeNull();

    // A reason that got in anyway — before the terminate, and never
    // cleared — does not hold the killed launch's slot.
    await db
      .update(workerLaunches)
      .set({ replacementReason: "stale_isolation" })
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(
      await store.confirmExecutionGone(intent.executionId, NOW, null),
    ).toBe("confirmed");
    expect(await store.listActiveExecutions("local_docker")).toEqual([]);
  });

  /** A queued turn as an append leaves it: turn, queue row, input receipt. */
  async function queueInput(sessionId: string, sequence: number) {
    const [turn] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence,
        message: `m${sequence}`,
        status: "queued",
      })
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db.insert(queueMessages).values({
      sessionId,
      turnId: turn.id,
      kind: "user_message",
      payload: { text: `m${sequence}` },
    });
    const receiptId = crypto.randomUUID();
    await db.insert(receipts).values({
      id: receiptId,
      ownerId: "owner-a",
      operation: sequence === 1 ? "create_session" : "append_message",
      targetRef: { session_id: sessionId, turn_id: String(sequence) },
      result: { turn_id: String(sequence), receipt_status: "accepted" },
    });
    return { receiptId, turnId: turn.id };
  }

  const FAILURE = {
    error: "Image worker:gone is not on this daemon",
    expectedAttempts: 0,
    quarantine: false,
    retryDelayMs: 60_000,
  };

  test("recordLaunchFailure counts, revokes the credential, and holds the next attempt back", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const nonce = await store.issueBootstrapNonce(intent);

    const floor = Date.now();
    expect(
      await store.recordLaunchFailure(intent, {
        ...FAILURE,
        error: "x".repeat(5_000),
        expectedCount: 0,
      }),
    ).toBe("backing_off");
    const [row] = await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(row?.launchFailureCount).toBe(1);
    expect(row?.nonceHash).toBeNull();
    expect(row?.lastLaunchError).toHaveLength(1_000);
    expect(row?.launchRetryAt?.getTime()).toBeGreaterThanOrEqual(
      floor + 60_000,
    );
    expect(row?.slotReleasedAt).toBeNull();
    const [active] = await store.listActiveExecutions("local_docker");
    expect(active).toMatchObject({
      launchFailureCount: 1,
      launchRetryDue: false,
    });
    // While it waits, no credential: a pass that lost its lock cannot
    // reopen the launch.
    await expect(store.issueBootstrapNonce(intent)).rejects.toThrow(
      "no bootstrap credential was issued",
    );

    // The same failure judged again from the old snapshot is not counted.
    expect(
      await store.recordLaunchFailure(intent, { ...FAILURE, expectedCount: 0 }),
    ).toBe("stale");
    // A dead resource built with the revoked credential is not counted
    // either, whatever count the caller read.
    expect(
      await store.recordLaunchFailure(intent, {
        ...FAILURE,
        expectedAttempts: 1,
        expectedCount: 1,
        expectedNonceFingerprint: launchNonceFingerprint(sha256(nonce)),
      }),
    ).toBe("stale");

    await db
      .update(workerLaunches)
      .set({ launchRetryAt: new Date(Date.now() - 1_000) })
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect((await store.listActiveExecutions("local_docker"))[0]).toMatchObject(
      { launchRetryDue: true },
    );
    await expect(store.issueBootstrapNonce(intent)).resolves.toMatch(/^wln_/);
  });

  test("beginLaunchAttempt opens one attempt per snapshot, and a failure for an older one is refused", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    expect(await store.beginLaunchAttempt(intent, 0)).toBe(1);
    // A second pass that read the same snapshot does not open another.
    expect(await store.beginLaunchAttempt(intent, 0)).toBeNull();
    // Only the attempt just opened is issued a credential.
    await expect(store.issueBootstrapNonce(intent, 0)).rejects.toThrow(
      "past this attempt",
    );
    await store.issueBootstrapNonce(intent, 1);
    // The failure of the attempt before this one is refused, and the
    // credential this attempt's resource holds survives it.
    expect(
      await store.recordLaunchFailure(intent, { ...FAILURE, expectedCount: 0 }),
    ).toBe("stale");
    const [row] = await db
      .select({ nonceHash: workerLaunches.nonceHash })
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(row?.nonceHash).not.toBeNull();
    // Its own failure is counted, and moves the attempts on with it.
    expect(
      await store.recordLaunchFailure(intent, {
        ...FAILURE,
        expectedAttempts: 1,
        expectedCount: 0,
      }),
    ).toBe("backing_off");
    expect((await store.listActiveExecutions("local_docker"))[0]).toMatchObject(
      { launchAttempts: 2, launchFailureCount: 1 },
    );
    // A released launch opens nothing.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await store.beginLaunchAttempt(intent, 2)).toBeNull();
  });

  test("recordLaunchFailure leaves a claimed, killed or released launch alone", async () => {
    for (const moveOn of ["claim", "kill", "release"] as const) {
      const sessionId = await insertUnassigned();
      const intent = await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });
      if (!intent) throw new Error("no intent");
      if (moveOn === "claim") {
        await db.insert(attempts).values({
          id: `att-${intent.executionId}`,
          sessionId,
          executionId: intent.executionId,
          leaseEpoch: 1,
          executionGeneration: 1,
          authRevision: 0,
          state: "running",
          leaseExpiresAt: new Date(Date.now() + 60_000),
        });
        await db
          .update(workerLaunches)
          .set({ claimedAttemptId: `att-${intent.executionId}` })
          .where(eq(workerLaunches.executionId, intent.executionId));
      } else if (moveOn === "kill") {
        await db
          .update(executions)
          .set({ desiredState: "terminated" })
          .where(eq(executions.id, intent.executionId));
      } else {
        await store.confirmExecutionGone(intent.executionId, NOW, null);
      }
      expect(
        await store.recordLaunchFailure(intent, {
          ...FAILURE,
          expectedCount: 0,
          quarantine: true,
        }),
      ).toBe("stale");
      const [row] = await db
        .select({ count: workerLaunches.launchFailureCount })
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, intent.executionId));
      expect(row?.count).toBe(0);
    }
  });

  test("a quarantine fails the queued input, drops the signal, and writes the kill", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const first = await queueInput(sessionId, 1);
    const second = await queueInput(sessionId, 2);
    await db
      .update(workerLaunches)
      .set({ launchFailureCount: 4, replacementReason: "stale_isolation" })
      .where(eq(workerLaunches.executionId, intent.executionId));
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });

    expect(
      await store.recordLaunchFailure(intent, {
        ...FAILURE,
        expectedCount: 4,
        quarantine: true,
      }),
    ).toBe("quarantined");
    // Each thread's failure line is the Slack role's to post: one wake for
    // the turns failed together. PGlite hands it over after the statement.
    await client.query("SELECT 1");
    expect(woken).toEqual(["turn_ended"]);

    const [launch] = await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.executionId, intent.executionId));
    expect(launch?.launchFailureCount).toBe(5);
    expect(launch?.launchRetryAt).toBeNull();
    expect(launch?.replacementReason).toBeNull();
    // The slot is still held: it comes back when the kill is confirmed.
    expect(launch?.slotReleasedAt).toBeNull();
    expect(await store.desiredStateOf(intent)).toBe("terminated");

    const failed = await db
      .select({
        status: turns.status,
        reason: turns.terminalReason,
        code: turns.errorCode,
      })
      .from(turns)
      .where(eq(turns.sessionId, sessionId));
    expect(failed).toEqual([
      { status: "failed", reason: "launch_failed", code: "LAUNCH_FAILED" },
      { status: "failed", reason: "launch_failed", code: "LAUNCH_FAILED" },
    ]);
    expect(
      await db
        .select()
        .from(queueMessages)
        .where(eq(queueMessages.sessionId, sessionId)),
    ).toEqual([]);
    for (const { receiptId } of [first, second]) {
      const [receipt] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      expect(receipt?.status).toBe("failed");
      expect(receipt?.error).toMatchObject({ code: "LAUNCH_FAILED" });
      expect(receipt?.result).toEqual({
        turn_id: receipt?.operation === "create_session" ? "1" : "2",
        receipt_status: "accepted",
      });
    }
    expect(
      await db
        .select()
        .from(unassignedSessions)
        .where(eq(unassignedSessions.sessionId, sessionId)),
    ).toEqual([]);
    const [session] = await db
      .select({ admission: sessions.admissionState, status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(session).toEqual({ admission: "active", status: "failed" });
    const [event] = await db
      .select({ payload: events.payload, type: events.type })
      .from(events)
      .where(eq(events.sessionId, sessionId));
    expect(event).toMatchObject({
      type: "status",
      payload: { phase: "failed", code: "LAUNCH_FAILED", failed_turn_count: 2 },
    });

    // The kill is confirmed like any other: the slot comes back and nothing
    // is signalled, since nothing is queued.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(
      (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
    ).toBe(0);
    expect((await store.inspectDemand({ limit: 10 })).waiting).toEqual([]);
  });

  describe("a launch waiting for room", () => {
    const NO_ROOM = "0/1 nodes are available: 1 Insufficient memory.";
    const DAY_MS = 24 * 60 * 60_000;

    async function waitingLaunch() {
      const sessionId = await insertUnassigned({ status: "queued" });
      const intent = await store.reserveLaunch({
        ...SPEC,
        backend: "kubernetes",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });
      if (!intent) throw new Error("no intent");
      await store.issueBootstrapNonce(intent);
      return { intent, sessionId };
    }

    const launchOf = async (executionId: string) => {
      const [launch] = await db
        .select()
        .from(workerLaunches)
        .where(eq(workerLaunches.executionId, executionId));
      return launch;
    };

    test("is begun once, keeps its start, and holds the credential open", async () => {
      const { intent } = await waitingLaunch();
      await db
        .update(workerLaunches)
        .set({ nonceExpiresAt: new Date(Date.now() + 1_000) })
        .where(eq(workerLaunches.executionId, intent.executionId));

      const first = await store.recordCapacityWait(intent, NO_ROOM);
      expect(first).toMatchObject({ began: true, previousMessage: null });
      const second = await store.recordCapacityWait(intent, "other words");
      expect(second).toMatchObject({ began: false, previousMessage: NO_ROOM });
      expect(second?.since).toEqual(first?.since as Date);

      const launch = await launchOf(intent.executionId);
      expect(launch?.capacityWaitMessage).toBe("other words");
      // Ten minutes from now, not the second the test left it.
      expect(launch?.nonceExpiresAt?.getTime()).toBeGreaterThan(
        Date.now() + 9 * 60_000,
      );
      const [active] = await store.listActiveExecutions("kubernetes");
      expect(active?.capacityWaitSince).toEqual(first?.since as Date);

      expect(await store.clearCapacityWait(intent)).toBeGreaterThanOrEqual(0);
      expect(await store.clearCapacityWait(intent)).toBeNull();
      expect(
        (await launchOf(intent.executionId))?.capacityWaitSince,
      ).toBeNull();
    });

    test("is not recorded for a launch a worker claimed or one asked to go", async () => {
      const { intent } = await waitingLaunch();
      await db
        .update(executions)
        .set({ desiredState: "terminated" })
        .where(eq(executions.id, intent.executionId));
      expect(await store.recordCapacityWait(intent, NO_ROOM)).toBeNull();
    });

    /** Moves the wait's start a day back, as if no room came all that time. */
    async function waitedADay(executionId: string) {
      const since = new Date(Date.now() - DAY_MS);
      await db
        .update(workerLaunches)
        .set({ capacityWaitSince: since })
        .where(eq(workerLaunches.executionId, executionId));
      return since;
    }

    /**
     * Nothing about the wait ended it: the launch still holds its slot and
     * is meant to run, its input is still queued and accepted, and the
     * session is shown waiting from when the wait began.
     */
    async function stillWaiting(
      intent: { executionId: string; generation: number },
      sessionId: string,
      receiptId: string,
      since: Date,
    ) {
      expect(await store.desiredStateOf(intent)).toBe("running");
      const launch = await launchOf(intent.executionId);
      expect(launch?.slotReleasedAt).toBeNull();
      expect(launch?.launchFailureCount).toBe(0);
      expect(launch?.capacityWaitSince).toEqual(since);
      expect(
        (await store.inspectDemand({ limit: 10 })).activeExecutionCount,
      ).toBe(1);
      expect(
        await db
          .select({ status: turns.status, reason: turns.terminalReason })
          .from(turns)
          .where(eq(turns.sessionId, sessionId)),
      ).toEqual([{ status: "queued", reason: null }]);
      const [receipt] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, receiptId));
      expect(receipt?.status).toBe("accepted");
      expect(receipt?.error).toBeNull();
      expect(
        await db
          .select({ payload: events.payload })
          .from(events)
          .where(eq(events.sessionId, sessionId)),
      ).toEqual([]);
    }

    test("long past fifteen minutes is still a wait: its input stays queued and the credential stays open", async () => {
      const { intent, sessionId } = await waitingLaunch();
      const first = await queueInput(sessionId, 1);
      await store.recordCapacityWait(intent, NO_ROOM);
      const since = await waitedADay(intent.executionId);

      const wait = await store.recordCapacityWait(intent, NO_ROOM);

      expect(wait).toMatchObject({ began: false, previousMessage: NO_ROOM });
      expect(wait?.waitedMs).toBeGreaterThanOrEqual(DAY_MS);
      expect(wait?.since).toEqual(since);
      const launch = await launchOf(intent.executionId);
      expect(launch?.nonceHash).not.toBeNull();
      expect(launch?.nonceExpiresAt?.getTime()).toBeGreaterThan(
        Date.now() + 9 * 60_000,
      );
      await stillWaiting(intent, sessionId, first.receiptId, since);
      const [session] = await db
        .select({ admission: sessions.admissionState, status: sessions.status })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(session).toEqual({ admission: "active", status: "queued" });
    });

    /** Reserved, and refused for room before anything was built. */
    async function roomlessLaunch() {
      const sessionId = await insertUnassigned({ status: "queued" });
      const intent = await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });
      if (!intent) throw new Error("no intent");
      return { intent, sessionId };
    }

    const NO_NETWORK =
      "the Docker daemon holds 4 worker networks, at EXECUTION_NETWORK_LIMIT 4";

    test("for a launch built nothing, is kept on the same wait without a credential to hold open", async () => {
      const { intent } = await roomlessLaunch();
      // `recordCapacityWait` keeps its guard: no credential, no wait.
      expect(await store.recordCapacityWait(intent, NO_NETWORK)).toBeNull();

      const first = await store.recordRoomWait(intent, NO_NETWORK);
      expect(first).toMatchObject({ began: true, previousMessage: null });
      const second = await store.recordRoomWait(intent, NO_NETWORK);
      expect(second).toMatchObject({
        began: false,
        previousMessage: NO_NETWORK,
      });
      expect(second?.since).toEqual(first?.since as Date);

      const launch = await launchOf(intent.executionId);
      expect(launch?.capacityWaitMessage).toBe(NO_NETWORK);
      expect(launch?.nonceHash).toBeNull();
      expect(launch?.nonceExpiresAt).toBeNull();
      const [active] = await store.listActiveExecutions("local_docker");
      expect(active?.capacityWaitSince).toEqual(first?.since as Date);
    });

    test("for a launch built nothing, is not kept once it is asked to go, claimed or another generation", async () => {
      const asked = await roomlessLaunch();
      await db
        .update(executions)
        .set({ desiredState: "terminated" })
        .where(eq(executions.id, asked.intent.executionId));
      expect(await store.recordRoomWait(asked.intent, NO_NETWORK)).toBeNull();

      const claimed = await roomlessLaunch();
      await db.insert(attempts).values({
        authRevision: 1,
        executionGeneration: claimed.intent.generation,
        executionId: claimed.intent.executionId,
        id: "att-room",
        leaseEpoch: 1,
        leaseExpiresAt: NOW,
        sessionId: claimed.sessionId,
        state: "running",
      });
      await db
        .update(workerLaunches)
        .set({ claimedAttemptId: "att-room" })
        .where(eq(workerLaunches.executionId, claimed.intent.executionId));
      expect(await store.recordRoomWait(claimed.intent, NO_NETWORK)).toBeNull();

      const moved = await roomlessLaunch();
      await db
        .update(executions)
        .set({ generation: moved.intent.generation + 1 })
        .where(eq(executions.id, moved.intent.executionId));
      expect(await store.recordRoomWait(moved.intent, NO_NETWORK)).toBeNull();

      for (const { intent } of [asked, claimed, moved]) {
        expect(
          (await launchOf(intent.executionId))?.capacityWaitSince,
        ).toBeNull();
      }
    });

    test("for a launch built nothing, long past fifteen minutes is still a wait with its input queued", async () => {
      const { intent, sessionId } = await roomlessLaunch();
      const first = await queueInput(sessionId, 1);
      await store.recordRoomWait(intent, NO_NETWORK);
      const since = await waitedADay(intent.executionId);

      const wait = await store.recordRoomWait(intent, NO_NETWORK);

      expect(wait).toMatchObject({ began: false });
      expect(wait?.waitedMs).toBeGreaterThanOrEqual(DAY_MS);
      await stillWaiting(intent, sessionId, first.receiptId, since);
    });

    test("for a resume, long past fifteen minutes is still a wait: it stays resuming with its receipt open and its checkpoint", async () => {
      const sessionId = await insertUnassigned({
        admissionState: "resuming",
        checkpointRevision: 3,
        status: "queued",
      });
      const intent = await store.reserveLaunch({
        ...SPEC,
        backend: "kubernetes",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });
      if (!intent) throw new Error("no intent");
      await store.issueBootstrapNonce(intent);
      const resumeReceipt = crypto.randomUUID();
      await db.insert(receipts).values({
        id: resumeReceipt,
        ownerId: "owner-a",
        operation: "resume",
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
        status: "accepted",
      });
      const input = await queueInput(sessionId, 1);
      await store.recordCapacityWait(intent, NO_ROOM);
      const since = await waitedADay(intent.executionId);

      expect(await store.recordCapacityWait(intent, NO_ROOM)).toMatchObject({
        began: false,
      });

      await stillWaiting(intent, sessionId, input.receiptId, since);
      const [session] = await db
        .select({
          admission: sessions.admissionState,
          checkpoint: sessions.checkpointRevision,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      expect(session).toEqual({ admission: "resuming", checkpoint: 3 });
      const [resume] = await db
        .select()
        .from(receipts)
        .where(eq(receipts.id, resumeReceipt));
      expect(resume?.status).toBe("accepted");
    });
  });

  test("settling a replacement leaves one asked for since alone", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    expect(await store.requestReplacement(intent, "stale_isolation", 0)).toBe(
      1,
    );
    // Another pass judged the rebuild and asked again before this one
    // settled the first.
    expect(await store.requestReplacement(intent, "nonce_expired", 1)).toBe(2);
    await store.settleReplacement(intent, 1);
    const reasonNow = async () =>
      (
        await db
          .select({ reason: workerLaunches.replacementReason })
          .from(workerLaunches)
          .where(eq(workerLaunches.executionId, intent.executionId))
      )[0]?.reason;
    expect(await reasonNow()).toBe("nonce_expired");
    await store.settleReplacement(intent, 2);
    expect(await reasonNow()).toBeNull();
  });

  test("a pending replacement defers an exit confirmation and says so", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    expect(await store.requestReplacement(intent, "stale_isolation", 0)).toBe(
      1,
    );
    expect(
      await store.confirmExecutionGone(intent.executionId, NOW, null),
    ).toBe("deferred");
    expect(await store.listActiveExecutions("local_docker")).toHaveLength(1);
  });

  test("confirmExecutionGone without an incarnation speaks for whatever the launch runs", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    await store.issueBootstrapNonce(intent);
    await store.issueBootstrapNonce(intent);
    expect(
      await store.confirmExecutionGone(intent.executionId, NOW, null),
    ).toBe("confirmed");
    expect(await store.listActiveExecutions("local_docker")).toEqual([]);
  });

  test("reserveLaunch stores the pinned image and limits with the launch, and refuses limits nothing could launch", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    const pinned = { image: SPEC.image, resources: SPEC.resources };
    expect(intent).toMatchObject(pinned);
    const [row] = await db.select().from(workerLaunches);
    expect(row?.image).toBe(SPEC.image);
    expect(row?.resources).toEqual(SPEC.resources);
    // And whom it was reserved for, which the line reads back.
    expect([row?.queueOwner, row?.queueSource]).toEqual([
      TEST_QUEUE.owner,
      TEST_QUEUE.source,
    ]);
    const [active] = await store.listActiveExecutions("local_docker");
    expect(active).toMatchObject(pinned);

    const other = await insertUnassigned();
    await expect(
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        resources: { ...SPEC.resources, memoryBytes: 0 },
        sessionId: other,
        slotLimit: 10,
      }),
    ).rejects.toThrow("memoryBytes 0 is not a positive integer");
    expect(await db.select().from(workerLaunches)).toHaveLength(1);
  });

  test("reserveLaunch keeps the worker limits with the launch, and a row from before them reads without", async () => {
    const workerLimits = { maxTurnSeconds: 600, providerMaxRetries: 2 };
    const pinned = { ...SPEC.resources, workerLimits };
    const sessionId = await insertUnassigned();
    await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      resources: pinned,
      sessionId,
      slotLimit: 10,
    });
    const before = await insertUnassigned();
    await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId: before,
      slotLimit: 10,
    });
    const active = await store.listActiveExecutions("local_docker");
    expect(active.find((e) => e.sessionId === sessionId)?.resources).toEqual(
      pinned,
    );
    expect(active.find((e) => e.sessionId === before)?.resources).toEqual(
      SPEC.resources,
    );

    await expect(
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        resources: {
          ...SPEC.resources,
          workerLimits: { maxTurnSeconds: 0, providerMaxRetries: 2 },
        },
        sessionId: await insertUnassigned(),
        slotLimit: 10,
      }),
    ).rejects.toThrow("workerLimits");
  });

  test("a launch holds both halves of its spec or neither, and a stored spec that is not one fails loudly", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const failure = await db
      .update(workerLaunches)
      .set({ resources: null })
      .where(eq(workerLaunches.executionId, intent.executionId))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(String((failure as Error).cause)).toMatch(
      /worker_launches_launch_spec_check/,
    );

    await db
      .update(workerLaunches)
      .set({ resources: { cpus: 1 } })
      .where(eq(workerLaunches.executionId, intent.executionId));
    await expect(store.listActiveExecutions("local_docker")).rejects.toThrow(
      "memoryBytes undefined is not a positive integer",
    );
  });

  test("a spec mismatch is a replacement reason like the others", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    const nonce = await store.issueBootstrapNonce(intent);
    expect(
      await store.requestReplacement(
        intent,
        "spec_mismatch",
        0,
        launchNonceFingerprint(sha256(nonce)),
      ),
    ).toBe(1);
    const [active] = await store.listActiveExecutions("local_docker");
    expect(active?.pendingReplacement).toBe("spec_mismatch");
  });

  test("the schema refuses a replacement reason it does not know", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    // Drizzle wraps the driver error; the constraint is named in its cause.
    const failure = await db
      .update(workerLaunches)
      .set({ replacementReason: "because" })
      .where(eq(workerLaunches.executionId, intent.executionId))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(failure).toBeInstanceOf(Error);
    expect(String((failure as Error).cause)).toMatch(
      /worker_launches_replacement_reason_check/,
    );
  });

  test("acquirePassLock hands out the lock once and releases it", async () => {
    const lock = await store.acquirePassLock();
    expect(lock).not.toBeNull();
    expect(lock?.signal.aborted).toBe(false);
    // PGlite is one session, so the same session re-acquires; the real
    // Postgres race is covered in scheduler-store.integration.test.ts.
    await lock?.release();
    expect(await store.acquirePassLock()).not.toBeNull();
  });

  test("filterKnown keeps refs whose row exists with the same generation", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("no intent");
    expect(
      await store.filterKnown(
        [
          intent,
          { executionId: intent.executionId, generation: 2 },
          { executionId: "exec-ghost", generation: 1 },
        ],
        "local_docker",
      ),
    ).toEqual([intent]);
    expect(await store.filterKnown([], "local_docker")).toEqual([]);

    // A launch that gave its slot back no longer owns its resource.
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await store.filterKnown([intent], "local_docker")).toEqual([]);
  });
  test("workspaces are retained until the session is finished with them", async () => {
    const active = await insertUnassigned();
    const paused = await insertUnassigned({ admissionState: "paused" });
    const recovery = await insertUnassigned({
      admissionState: "recovery_required",
    });
    const stopped = await insertUnassigned({ admissionState: "stopped" });
    const closed = await insertUnassigned({ admissionState: "closed" });
    const gone = crypto.randomUUID();

    const retained = await store.filterRetainedSessions(
      [active, paused, recovery, stopped, closed, gone],
      DAY,
    );

    // Everything but `closed` is resumed into the same working tree, so the
    // workspace has to outlive the container. `stopped` is the one that looks
    // terminal and is not: resume takes only an expected revision, so it comes
    // back on the same session id and the same volume name.
    expect(new Set(retained)).toEqual(
      new Set([active, paused, recovery, stopped]),
    );
  });

  test("a finished session still holding a live execution keeps its workspace", async () => {
    // Close is recorded before the container is torn down; reclaiming the
    // volume in that window would pull it out from under a running worker.
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("reservation refused");
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, sessionId));

    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([
      sessionId,
    ]);

    await store.recordObservation(intent, {
      found: false,
      observedAt: NOW,
      providerRef: null,
      state: "terminated",
    });
    // Seeing it terminated is not the release: the launch keeps its slot, and
    // the session with it, until the pass confirms the resource is gone.
    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([
      sessionId,
    ]);

    await store.confirmExecutionGone(intent.executionId, NOW, null);
    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([]);
  });

  test("a stopped session keeps its workspace for its TTL once its container is gone", async () => {
    // The regression this guards: `stopped` reads as terminal but is the
    // state an explicit resume comes back from, into this very volume.
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("reservation refused");
    await db
      .update(sessions)
      .set({ admissionState: "stopped" })
      .where(eq(sessions.id, sessionId));
    await store.recordObservation(intent, {
      found: false,
      observedAt: NOW,
      providerRef: null,
      state: "terminated",
    });
    await store.confirmExecutionGone(intent.executionId, new Date(), null);

    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([
      sessionId,
    ]);
  });

  test("an id that is not a session id is retained rather than judged", async () => {
    // A volume labelled with something else is not ours to reason about, and
    // binding it to a uuid column would throw and take the whole GC step down.
    expect(await store.filterRetainedSessions(["not-a-uuid"], DAY)).toEqual([
      "not-a-uuid",
    ]);
    expect(await store.filterRetainedSessions([], DAY)).toEqual([]);
  });

  test("seventy thousand listed sessions are judged in one call", async () => {
    // A statement's values are counted in 16 bits (PGlite reads them as
    // signed, so it already fails past 32,767); one value per id would make
    // this call throw and the whole GC step reclaim nothing.
    const kept = await insertUnassigned({ admissionState: "stopped" });
    const closed = await insertUnassigned({ admissionState: "closed" });
    const unlisted = Array.from({ length: 70_000 }, () => crypto.randomUUID());

    expect(
      await store.filterRetainedSessions(
        [...unlisted, kept, closed, "not-a-uuid"],
        DAY,
      ),
    ).toEqual(["not-a-uuid", kept]);
  });

  test("a stopped session is kept for its TTL and is a candidate after it", async () => {
    const recent = await insertUnassigned({ admissionState: "stopped" });
    const old = await insertUnassigned({
      admissionState: "stopped",
      updatedAt: new Date(Date.now() - DAY_MS - 60_000),
    });
    const oldPaused = await insertUnassigned({
      admissionState: "paused",
      updatedAt: new Date(Date.now() - DAY_MS - 60_000),
    });

    // Only `stopped` expires: a paused session resumes through its own path.
    expect(
      new Set(
        await store.filterRetainedSessions([recent, old, oldPaused], DAY),
      ),
    ).toEqual(new Set([recent, oldPaused]));
    // A zero TTL makes every stopped session a candidate at once.
    expect(
      await store.filterRetainedSessions([recent], { stoppedTtlMs: 0 }),
    ).toEqual([]);
  });

  test("without a stopped TTL no stopped session is a candidate or claimed, however old", async () => {
    const ancient = await insertUnassigned({
      admissionState: "stopped",
      updatedAt: new Date(Date.now() - 3651 * DAY_MS),
    });
    const closed = await insertUnassigned({ admissionState: "closed" });

    expect(
      new Set(await store.filterRetainedSessions([ancient, closed], {})),
    ).toEqual(new Set([ancient]));
    expect(
      await store.claimWorkspaceReclaim({
        sessionId: ancient,
        workspaceId: "ap-ws-ancient",
      }),
    ).toEqual({ kind: "retained" });
    expect(
      await store.claimWorkspaceReclaim({
        sessionId: closed,
        workspaceId: "ap-ws-closed",
      }),
    ).toEqual({ kind: "unclaimed" });
  });

  test("a closed session keeps its workspace until workspace_retained_until, then gives it up at once", async () => {
    const kept = await insertUnassigned({
      admissionState: "closed",
      workspaceRetainedUntil: new Date(Date.now() + DAY_MS),
    });
    const lapsed = await insertUnassigned({
      admissionState: "closed",
      workspaceRetainedUntil: new Date(Date.now() - 60_000),
    });
    // A terminate or a person's close sets no time: reclaimed at once.
    const unset = await insertUnassigned({ admissionState: "closed" });
    const input = { ...DAY, workspaceId: "ap-ws-x" };

    expect(
      new Set(await store.filterRetainedSessions([kept, lapsed, unset], DAY)),
    ).toEqual(new Set([kept]));
    expect(
      await store.claimWorkspaceReclaim({ ...input, sessionId: kept }),
    ).toEqual({ kind: "retained" });
    expect(
      await store.claimWorkspaceReclaim({ ...input, sessionId: lapsed }),
    ).toEqual({ kind: "unclaimed" });
    expect(
      await store.claimWorkspaceReclaim({ ...input, sessionId: unset }),
    ).toEqual({ kind: "unclaimed" });
  });

  test("a claim left pending from before a close that keeps the workspace waits out the keep", async () => {
    const pending = {
      admissionState: "closed" as const,
      workspaceReclaimClaimedAt: new Date(Date.now() - DAY_MS),
      workspaceReclaimId: crypto.randomUUID(),
    };
    const kept = await insertUnassigned({
      ...pending,
      workspaceReclaimWorkspaceId: "ap-ws-kept",
      workspaceRetainedUntil: new Date(Date.now() + DAY_MS),
    });
    const lapsed = await insertUnassigned({
      ...pending,
      workspaceReclaimId: crypto.randomUUID(),
      workspaceReclaimWorkspaceId: "ap-ws-lapsed",
      workspaceRetainedUntil: new Date(Date.now() - 60_000),
    });

    const listed = await store.listPendingWorkspaceReclaims();
    expect(listed.map(({ sessionId }) => sessionId)).toEqual([lapsed]);
    expect(listed.map(({ sessionId }) => sessionId)).not.toContain(kept);
  });

  test("a claim is needed only where a resume could still come back", async () => {
    const closed = await insertUnassigned({ admissionState: "closed" });
    const input = { stoppedTtlMs: DAY_MS, workspaceId: "ap-ws-x" };

    expect(
      await store.claimWorkspaceReclaim({ ...input, sessionId: closed }),
    ).toEqual({ kind: "unclaimed" });
    expect(
      await store.claimWorkspaceReclaim({
        ...input,
        sessionId: crypto.randomUUID(),
      }),
    ).toEqual({ kind: "unclaimed" });
    expect(
      await store.claimWorkspaceReclaim({ ...input, sessionId: "not-a-uuid" }),
    ).toEqual({ kind: "retained" });
  });

  const DETACHED = { ...DAY, detachedTtlMs: DAY_MS };

  function ranTurn(sessionId: string, sequence: number) {
    return {
      sessionId,
      sequence,
      message: `turn ${sequence}`,
      status: "completed",
      startedAt: new Date(),
      deliveryStartedAt: new Date(),
      endedAt: new Date(),
    };
  }

  /**
   * Active, its row last changed a day and a minute ago (its worker leaving),
   * turn 1 run and checkpoint 1 taken at it.
   */
  async function detached(
    overrides: Partial<typeof sessions.$inferInsert> = {},
  ): Promise<string> {
    const sessionId = await insertUnassigned({
      checkpointRevision: 1,
      updatedAt: new Date(Date.now() - DAY_MS - 60_000),
      ...overrides,
    });
    const [turn] = await db
      .insert(turns)
      .values(ranTurn(sessionId, 1))
      .returning({ id: turns.id });
    if (!turn) throw new Error("no turn");
    await db.insert(checkpoints).values({
      sessionId,
      revision: 1,
      manifestRef: `manifests/${sessionId}/1`,
      manifestSha256: createHash("sha256").update(sessionId).digest("hex"),
      turnId: turn.id,
    });
    return sessionId;
  }

  test("an active session no worker served for a day gives up its workspace when its checkpoint covers its last turn, and its next launch waits for the removal", async () => {
    const sessionId = await detached();
    const claim = (ttls: WorkspaceTtls) =>
      store.claimWorkspaceReclaim({
        ...ttls,
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
      });

    // No rule without its TTL: kept, as every active session was.
    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([
      sessionId,
    ]);
    expect(await claim(DAY)).toEqual({ kind: "retained" });

    expect(await store.filterRetainedSessions([sessionId], DETACHED)).toEqual(
      [],
    );
    const claimed = await claim(DETACHED);
    if (claimed.kind !== "claimed") throw new Error("not claimed");
    const reserve = () =>
      store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 10,
      });
    // Input since: its launch, whose claim hands it the checkpoint to
    // restore, starts on the new volume only.
    expect(await reserve()).toBeNull();
    await store.finishWorkspaceReclaim({
      sessionId,
      claimId: claimed.claimId,
      outcome: "removed",
    });
    const [row] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(row?.admissionState).toBe("active");
    expect(row?.workspaceReclaimedAt).not.toBeNull();
    expect(await reserve()).not.toBeNull();
  });

  /** A detached session whose last attempts ended so, each a failed restore. */
  async function failedRestores(ends: string[]): Promise<string> {
    const sessionId = await detached({ restoreFailureCount: ends.length });
    for (const [index, endReason] of ends.entries()) {
      const executionId = `exec-${sessionId}-${index}`;
      await seedLaunch(executionId, sessionId, "local_docker");
      await db
        .update(workerLaunches)
        .set({ slotReleasedAt: new Date() })
        .where(eq(workerLaunches.executionId, executionId));
      await db.insert(attempts).values({
        id: `attempt-${sessionId}-${index}`,
        sessionId,
        executionId,
        authRevision: 1,
        executionGeneration: 1,
        leaseEpoch: index + 1,
        leaseExpiresAt: new Date(),
        state: "lost",
        endReason,
        endedAt: new Date(),
      });
    }
    return sessionId;
  }

  test("a detached session whose restores were only cut off gives up its workspace past its time, and not before", async () => {
    const sessionId = await failedRestores(["lease_expired", "execution_gone"]);
    const claim = (detachedTtlMs: number) =>
      store.claimWorkspaceReclaim({
        ...DAY,
        detachedTtlMs,
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
      });
    expect((await claim(2 * DAY_MS)).kind).toBe("retained");
    expect(await store.filterRetainedSessions([sessionId], DETACHED)).toEqual(
      [],
    );
    expect((await claim(DAY_MS)).kind).toBe("claimed");
  });

  test("a task an earlier release set aside goes by how long idle workspaces are kept, and a turn queued for it launches it again", async () => {
    const setAside = { dormantSince: new Date(Date.now() - 20 * DAY_MS) };
    const sessionId = await detached(setAside);
    const month = { ...DAY, detachedTtlMs: 30 * DAY_MS };
    const claim = (ttls: WorkspaceTtls) =>
      store.claimWorkspaceReclaim({
        ...ttls,
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
      });
    expect(await store.filterRetainedSessions([sessionId], month)).toEqual([
      sessionId,
    ]);
    expect((await claim(month)).kind).toBe("retained");
    const claimed = await claim(DETACHED);
    if (claimed.kind !== "claimed") throw new Error("not claimed");
    await store.finishWorkspaceReclaim({
      sessionId,
      claimId: claimed.claimId,
      outcome: "removed",
    });
    await db.insert(turns).values({
      sessionId,
      sequence: 2,
      message: "back to it",
      status: "queued",
    });
    expect(
      await store.reserveLaunch({
        ...SPEC,
        backend: "local_docker",
        now: NOW,
        sessionId,
        slotLimit: 10,
      }),
    ).not.toBeNull();
  });

  test("what changes an idle or stopped session meanwhile does not keep its workspace longer; one that rested before the clock was kept goes by its last change", async () => {
    const rested = new Date(Date.now() - DAY_MS - 60_000);
    const TTLS = { ...DETACHED, stoppedTtlMs: DAY_MS };
    const verdictOf = async (sessionId: string) => {
      const [kept] = await store.filterRetainedSessions([sessionId], TTLS);
      const claim = await store.claimWorkspaceReclaim({
        ...TTLS,
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
      });
      // The pass's pick and the claim under the lock read one clock.
      expect(kept === undefined).toBe(claim.kind === "claimed");
      return claim.kind;
    };
    for (const admissionState of ["active", "stopped"] as const) {
      const known = await detached({ admissionState, restedAt: rested });
      const unknown = await detached({ admissionState });
      for (const id of [known, unknown]) {
        await db
          .update(sessions)
          .set({ title: "renamed", updatedAt: new Date() })
          .where(eq(sessions.id, id));
      }
      expect(await verdictOf(known)).toBe("claimed");
      expect(await verdictOf(unknown)).toBe("retained");
    }
  });

  test("the clock starts when the last worker leaves or the session stops, and stands still while it has one", async () => {
    const sessionId = await insertUnassigned({ checkpointRevision: 1 });
    const set = async (values: Partial<typeof sessions.$inferInsert>) => {
      const [row] = await db
        .update(sessions)
        .set(values)
        .where(eq(sessions.id, sessionId))
        .returning({ at: sessions.restedAt });
      return row?.at ?? null;
    };
    await seedLaunch(`exec-${sessionId}`, sessionId, "local_docker");
    expect(await set({ title: "one" })).toBeNull();
    expect(await set({ executionId: `exec-${sessionId}` })).toBeNull();
    const left = await set({ executionId: null });
    expect(left).not.toBeNull();
    expect(await set({ title: "two", updatedAt: new Date() })).toEqual(left);
    const dayAgo = new Date(Date.now() - DAY_MS);
    expect(await set({ restedAt: dayAgo })).toEqual(dayAgo);
    const stopped = await set({ admissionState: "stopped" });
    expect(stopped?.getTime()).toBeGreaterThan(dayAgo.getTime());
    expect(await set({ admissionState: "resuming" })).toBeNull();
    expect(await set({ admissionState: "recovery_required" })).toBeNull();
    expect(await set({ admissionState: "active" })).not.toBeNull();
  });

  test("a detached session keeps its workspace wherever its restore could come back short", async () => {
    // Input waiting for a launch: the volume is about to be mounted.
    const queued = await detached();
    await db.insert(turns).values({
      sessionId: queued,
      sequence: 2,
      message: "turn 2",
      status: "queued",
    });
    // Turn 2 ran and its capture never committed: checkpoint 1 is turn 1's.
    const uncovered = await detached({
      checkpointPendingReason: "publish_failed",
    });
    await db.insert(turns).values(ranTurn(uncovered, 2));
    // Still bound to an execution whose slot is back.
    const bound = await detached();
    await seedLaunch(`exec-${bound}`, bound, "local_docker");
    await db
      .update(workerLaunches)
      .set({ slotReleasedAt: new Date() })
      .where(eq(workerLaunches.executionId, `exec-${bound}`));
    await db
      .update(sessions)
      .set({ executionId: `exec-${bound}` })
      .where(eq(sessions.id, bound));
    // Turn 2 still open when its worker left: checkpoint 1 is short of it.
    const [running, needsInput] = [await detached(), await detached()];
    for (const [sessionId, status] of [
      [running, "running"],
      [needsInput, "needs_input"],
    ] as const) {
      await db.insert(turns).values({
        sessionId,
        sequence: 2,
        message: "turn 2",
        status,
        startedAt: new Date(),
        deliveryStartedAt: new Date(),
      });
    }
    const kept = {
      recent: await detached({ updatedAt: new Date() }),
      // The whole day counts, to the minute.
      aMinuteShortOfADay: await detached({
        updatedAt: new Date(Date.now() - DAY_MS + 60_000),
      }),
      // No turn ran and nothing was captured: the volume is all there is.
      noRestorePoint: await insertUnassigned({
        updatedAt: new Date(Date.now() - DAY_MS - 60_000),
      }),
      mirrorError: await detached({ checkpointPendingReason: "mirror_error" }),
      transcriptTooLarge: await detached({
        checkpointPendingReason: "transcript_too_large",
      }),
      uncovered,
      queued,
      running,
      needsInput,
      // A restore stops before it clears the tree it replaces.
      restoreRefused: await failedRestores([
        restoreRefusedReason("CHECKPOINT_DAMAGED", "digest"),
      ]),
      oneOfTwoRefused: await failedRestores([
        restoreRefusedReason("CHECKPOINT_UNAVAILABLE", "store"),
        "execution_gone",
      ]),
      restoreEndedUnknown: await failedRestores(["Error: no such file"]),
      restoreUnrecorded: await detached({ restoreFailureCount: 1 }),
      legacyPod: await detached({ podId: "pod-1" }),
      bound,
      recovery: await detached({ admissionState: "recovery_required" }),
    };

    const verdicts: Record<string, string> = {};
    for (const [why, sessionId] of Object.entries(kept)) {
      const claim = await store.claimWorkspaceReclaim({
        ...DETACHED,
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
      });
      verdicts[why] = claim.kind;
    }
    expect(verdicts).toEqual(
      Object.fromEntries(Object.keys(kept).map((why) => [why, "retained"])),
    );
    // What the row alone tells is kept without a claim; the rest is the
    // claim's to refuse, under the lock.
    expect(
      new Set(
        await store.filterRetainedSessions(Object.values(kept), DETACHED),
      ),
    ).toEqual(
      new Set([
        kept.recent,
        kept.aMinuteShortOfADay,
        kept.noRestorePoint,
        kept.legacyPod,
        kept.bound,
        kept.recovery,
      ]),
    );
  });

  test("a pass takes the workspaces of as many detached sessions as its batch, and the next pass those it left", async () => {
    const ids = [await detached(), await detached(), await detached()];
    const volumes = new Map(ids.map((id) => [`ap-ws-${id}`, id]));
    const unused = () => {
      throw new Error("not part of workspace reclaim");
    };
    const backend: ExecutionBackend = {
      assertReplaceable: unused,
      capabilities: () => ({ suspend: false }),
      ensureExecution: unused,
      inspect: unused,
      kind: "local_docker",
      listManaged: unused,
      async listWorkspaces() {
        return [...volumes].map(([id, sessionId]) => ({
          createdAt: new Date(0),
          id,
          sessionId,
        }));
      },
      async removeWorkspace(id) {
        volumes.delete(id);
        return { outcome: "removed" };
      },
      resolveImage: unused,
      terminate: unused,
    };
    const pass = () =>
      reclaimWorkspaces({
        backend,
        logger: { error() {}, info() {}, warn() {} },
        store,
        workspaceTtls: { ...DETACHED, detachedBatch: 2 },
      });

    const first = await pass();
    expect(first.workspacesReclaimed).toHaveLength(2);
    expect(first.workspacesFailed).toEqual([]);
    // Left as it was, not refused: no claim, nothing recorded gone.
    const [[workspace, left] = []] = [...volumes];
    expect(volumes.size).toBe(1);
    const [row] = await db
      .select({
        claim: sessions.workspaceReclaimId,
        reclaimedAt: sessions.workspaceReclaimedAt,
      })
      .from(sessions)
      .where(eq(sessions.id, left ?? ""));
    expect(row).toEqual({ claim: null, reclaimedAt: null });

    expect((await pass()).workspacesReclaimed).toEqual([workspace ?? ""]);
    expect(volumes.size).toBe(0);
  });

  test("more workspaces than a statement takes parameters are judged in one query", async () => {
    const gone = Array.from({ length: 70_000 }, () => crypto.randomUUID());
    const active = await insertUnassigned();
    const sessionId = await detached();

    expect(
      await store.filterRetainedSessions(
        [...gone, active, sessionId],
        DETACHED,
      ),
    ).toEqual([active]);
  });

  test("an expired stopped session is claimed once, and nothing else is", async () => {
    const stoppedAt = new Date(Date.now() - DAY_MS - 60_000);
    const active = await insertUnassigned({ updatedAt: stoppedAt });
    const recent = await insertUnassigned({ admissionState: "stopped" });
    const old = await insertUnassigned({
      admissionState: "stopped",
      updatedAt: stoppedAt,
    });
    const claim = (sessionId: string) =>
      store.claimWorkspaceReclaim({
        sessionId,
        stoppedTtlMs: DAY_MS,
        workspaceId: `ap-ws-${sessionId}`,
      });

    expect(await claim(active)).toEqual({ kind: "retained" });
    expect(await claim(recent)).toEqual({ kind: "retained" });
    const claimed = await claim(old);
    if (claimed.kind !== "claimed") throw new Error("not claimed");
    // One at a time: the pending claim is settled by the sweep, not doubled.
    expect(await claim(old)).toEqual({ kind: "retained" });

    const [row] = await db.select().from(sessions).where(eq(sessions.id, old));
    expect(row?.workspaceReclaimId).toBe(claimed.claimId);
    expect(row?.workspaceReclaimWorkspaceId).toBe(`ap-ws-${old}`);
    expect(row?.workspaceReclaimClaimedAt).not.toBeNull();
    // The stop's clock is what the TTL reads; claiming must not move it.
    expect(row?.updatedAt).toEqual(stoppedAt);
    expect(await store.listPendingWorkspaceReclaims()).toEqual([
      {
        claimId: claimed.claimId,
        sessionId: old,
        workspaceId: `ap-ws-${old}`,
      },
    ]);
  });

  test("a stopped session whose launch still holds its slot is not claimed", async () => {
    const sessionId = await insertUnassigned();
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("reservation refused");
    await db
      .update(sessions)
      .set({
        admissionState: "stopped",
        updatedAt: new Date(Date.now() - DAY_MS - 60_000),
      })
      .where(eq(sessions.id, sessionId));
    const claim = () =>
      store.claimWorkspaceReclaim({
        sessionId,
        stoppedTtlMs: DAY_MS,
        workspaceId: "ap-ws-held",
      });

    expect(await store.filterRetainedSessions([sessionId], DAY)).toEqual([
      sessionId,
    ]);
    expect(await claim()).toEqual({ kind: "retained" });

    await store.recordObservation(intent, {
      found: false,
      observedAt: NOW,
      providerRef: null,
      state: "terminated",
    });
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    await db
      .update(sessions)
      .set({ restedAt: new Date(Date.now() - DAY_MS - 60_000) })
      .where(eq(sessions.id, sessionId));

    expect((await claim()).kind).toBe("claimed");
  });

  const PAUSED_TTLS = { stoppedTtlMs: DAY_MS, pausedTtlMs: DAY_MS };

  /** Paused a day and a minute ago, with a checkpoint to resume from. */
  function expiredPaused(
    overrides: Partial<typeof sessions.$inferInsert> = {},
  ) {
    return insertUnassigned({
      admissionState: "paused",
      checkpointRevision: 2,
      pausedAt: new Date(Date.now() - DAY_MS - 60_000),
      ...overrides,
    });
  }

  test("a paused session with a checkpoint is a candidate once its TTL from the pause runs out", async () => {
    const old = await expiredPaused({ updatedAt: new Date() });
    const recent = await expiredPaused({ pausedAt: new Date() });
    const noPointer = await expiredPaused({ checkpointRevision: null });
    const noClock = await expiredPaused({ pausedAt: null });
    const ids = [old, recent, noPointer, noClock];

    // The pause's own clock is read, not `updated_at`. A session with no
    // clock goes on to the claim, which stamps one.
    expect(
      new Set(await store.filterRetainedSessions(ids, PAUSED_TTLS)),
    ).toEqual(new Set([recent, noPointer]));
    // Without a paused TTL, no paused session is a candidate.
    expect(new Set(await store.filterRetainedSessions(ids, DAY))).toEqual(
      new Set(ids),
    );
  });

  test("a paused session is claimed only with a checkpoint its resume would restore", async () => {
    const claim = (sessionId: string, ttls: typeof DAY = PAUSED_TTLS) =>
      store.claimWorkspaceReclaim({
        sessionId,
        workspaceId: `ap-ws-${sessionId}`,
        ...ttls,
      });
    const pausedAt = new Date(Date.now() - DAY_MS - 60_000);
    const old = await expiredPaused({ pausedAt });

    expect(await claim(await expiredPaused({ pausedAt: new Date() }))).toEqual({
      kind: "retained",
    });
    // Paused before paused_at existed: the first claim starts its TTL and
    // keeps the volume, and the next one inside that TTL keeps it too.
    const unstamped = await expiredPaused({ pausedAt: null });
    const before = Date.now();
    expect(await claim(unstamped)).toEqual({ kind: "retained" });
    const [stamped] = await db
      .select({ pausedAt: sessions.pausedAt })
      .from(sessions)
      .where(eq(sessions.id, unstamped));
    expect(stamped?.pausedAt?.getTime()).toBeGreaterThanOrEqual(before - 5_000);
    expect(await claim(unstamped)).toEqual({ kind: "retained" });
    expect(
      await claim(await expiredPaused({ checkpointRevision: null })),
    ).toEqual({ kind: "retained" });
    // Retired by start_fresh: a resume would refuse it.
    expect(
      await claim(await expiredPaused({ contextResetCheckpointRevision: 2 })),
    ).toEqual({ kind: "retained" });
    expect(await claim(await expiredPaused({ podId: "legacy-pod" }))).toEqual({
      kind: "retained",
    });
    expect(
      await claim(
        await expiredPaused({ admissionState: "pausing", pausedAt: null }),
      ),
    ).toEqual({ kind: "retained" });
    expect(await claim(old, DAY)).toEqual({ kind: "retained" });

    const claimed = await claim(old);
    if (claimed.kind !== "claimed") throw new Error("not claimed");
    const [row] = await db.select().from(sessions).where(eq(sessions.id, old));
    expect(row?.workspaceReclaimId).toBe(claimed.claimId);
    // The pause's clock is what the TTL reads; claiming must not move it.
    expect(row?.pausedAt).toEqual(pausedAt);
  });

  test("paused_at is stamped by entering paused, kept by other writes and cleared by leaving", async () => {
    const sessionId = await insertUnassigned();
    const row = async () => {
      const [found] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (!found) throw new Error("no session");
      return found;
    };
    const set = (values: Partial<typeof sessions.$inferInsert>) =>
      db.update(sessions).set(values).where(eq(sessions.id, sessionId));

    expect((await row()).pausedAt).toBeNull();
    await set({ admissionState: "pausing" });
    expect((await row()).pausedAt).toBeNull();
    const before = Date.now();
    await set({ admissionState: "paused" });
    const paused = (await row()).pausedAt;
    if (paused === null) throw new Error("paused_at not stamped");
    expect(paused.getTime()).toBeGreaterThanOrEqual(before - 5_000);

    // A later write to the row, even one carrying an older clock, keeps it.
    await set({ title: "renamed", updatedAt: new Date(0) });
    expect((await row()).pausedAt).toEqual(paused);

    await set({ admissionState: "resuming" });
    expect((await row()).pausedAt).toBeNull();
  });

  test("a paused session whose launch still holds its slot is not claimed", async () => {
    const sessionId = await insertUnassigned({ checkpointRevision: 2 });
    const intent = await store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit: 10,
    });
    if (!intent) throw new Error("reservation refused");
    await db
      .update(sessions)
      .set({ admissionState: "paused" })
      .where(eq(sessions.id, sessionId));
    const backdate = () =>
      db
        .update(sessions)
        .set({ pausedAt: new Date(Date.now() - DAY_MS - 60_000) })
        .where(eq(sessions.id, sessionId));
    await backdate();
    const claim = () =>
      store.claimWorkspaceReclaim({
        sessionId,
        workspaceId: "ap-ws-held",
        ...PAUSED_TTLS,
      });

    expect(
      await store.filterRetainedSessions([sessionId], PAUSED_TTLS),
    ).toEqual([sessionId]);
    expect(await claim()).toEqual({ kind: "retained" });

    await store.recordObservation(intent, {
      found: false,
      observedAt: NOW,
      providerRef: null,
      state: "terminated",
    });
    await store.confirmExecutionGone(intent.executionId, NOW, null);
    await backdate();

    expect((await claim()).kind).toBe("claimed");
  });

  test("a claim is settled only by its own id", async () => {
    const stoppedAt = new Date(Date.now() - DAY_MS - 60_000);
    const removed = await insertUnassigned({
      admissionState: "stopped",
      updatedAt: stoppedAt,
    });
    const released = await insertUnassigned({
      admissionState: "stopped",
      updatedAt: stoppedAt,
    });
    const claimOf = async (sessionId: string) => {
      const result = await store.claimWorkspaceReclaim({
        sessionId,
        stoppedTtlMs: DAY_MS,
        workspaceId: "ap-ws-y",
      });
      if (result.kind !== "claimed") throw new Error("not claimed");
      return result.claimId;
    };
    const removedClaim = await claimOf(removed);
    const releasedClaim = await claimOf(released);
    const rowOf = async (sessionId: string) =>
      (await db.select().from(sessions).where(eq(sessions.id, sessionId)))[0];

    await store.finishWorkspaceReclaim({
      claimId: crypto.randomUUID(),
      outcome: "removed",
      sessionId: removed,
    });
    expect((await rowOf(removed))?.workspaceReclaimId).toBe(removedClaim);

    await store.finishWorkspaceReclaim({
      claimId: removedClaim,
      outcome: "removed",
      sessionId: removed,
    });
    await store.finishWorkspaceReclaim({
      claimId: releasedClaim,
      outcome: "released",
      sessionId: released,
    });

    const afterRemoved = await rowOf(removed);
    expect(afterRemoved?.workspaceReclaimId).toBeNull();
    expect(afterRemoved?.workspaceReclaimWorkspaceId).toBeNull();
    expect(afterRemoved?.workspaceReclaimedAt).not.toBeNull();
    expect(afterRemoved?.updatedAt).toEqual(stoppedAt);
    const afterReleased = await rowOf(released);
    expect(afterReleased?.workspaceReclaimId).toBeNull();
    expect(afterReleased?.workspaceReclaimedAt).toBeNull();
    expect(await store.listPendingWorkspaceReclaims()).toEqual([]);
  });
});

describe("long work in line waits only behind short work: no count of long work holds it back", () => {
  const SLOTS = 10;
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);

  /** A session whose running turn holds a slot as long work. */
  async function longTurnRunning() {
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-a",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    await seedLaunch(`exec-${sessionId}`, sessionId, "local_docker");
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "long",
      status: "running",
      startedAt: ago(SEAT_RULES.longTurnSec + 60),
    });
  }

  /** Whose line a session's first queued turn is in, and for how long. */
  type InLine = { owner?: string; waitedS?: number };
  const queued = ({ owner, waitedS }: InLine) => ({
    ...(owner === undefined
      ? {}
      : {
          queueOwner: queueOwnerKeySchema.parse(owner),
          queueSource: queueSourceKeySchema.parse("chat"),
        }),
    ...(waitedS === undefined ? {} : { queueSince: ago(waitedS) }),
  });

  /**
   * A session in line whose first turn ran `ranS` and ended to give its slot
   * up, and whose last turn carries it on. With `personAhead`, a turn a
   * person sent while the first ran is queued ahead of the carried one.
   */
  async function yieldedInLine(
    ranS: number,
    over: Partial<typeof sessions.$inferInsert> = {},
    inLine: InLine & { personAhead?: boolean } = {},
  ) {
    const sessionId = await insertUnassigned(over);
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "long",
      status: "interrupted",
      terminalReason: TURN_SLOT_YIELDED_REASON,
      startedAt: ago(ranS + 30),
      endedAt: ago(30),
    });
    await carriedOn(sessionId, inLine);
    return sessionId;
  }

  /**
   * Turn 1 carried on by the session's last queued turn; with `personAhead`,
   * a turn a person sent while turn 1 ran is queued ahead of it.
   */
  async function carriedOn(
    sessionId: string,
    inLine: InLine & { personAhead?: boolean },
    reason = "boundary_stop",
  ) {
    if (inLine.personAhead) {
      await db.insert(turns).values({
        sessionId,
        sequence: 2,
        message: "from a person",
        status: "queued",
        sentByPerson: true,
        ...queued(inLine),
      });
    }
    await db.insert(turns).values({
      sessionId,
      sequence: inLine.personAhead ? 3 : 2,
      message: "carry on",
      status: "queued",
      requesterAuth: { carried_from: { turn: "1", reason } },
      ...queued(inLine),
    });
  }

  /**
   * A session in line whose first turn ran `ranS` and ended `ran_long`, and
   * whose worker went at that boundary and gave its slot back. `drained`:
   * the scheduler had asked the launch to drain for its replacement; else
   * the worker gave the slot back at the turn's end on its own. `completed`:
   * the first turn finished instead, and the queued one follows up a push.
   */
  async function ranLongInLine(
    ranS: number,
    {
      drained,
      completed,
      reason = TURN_RAN_LONG_REASON,
      ...inLine
    }: InLine & {
      drained: boolean;
      completed?: boolean;
      reason?: string;
      personAhead?: boolean;
    },
  ) {
    const sessionId = await insertUnassigned();
    const executionId = `exec-${sessionId}`;
    const attemptId = `attempt-${sessionId}`;
    await db.insert(executions).values({
      backend: "local_docker",
      desiredState: "terminated",
      generation: 1,
      id: executionId,
      observedState: "terminated",
      sessionId,
    });
    await db.insert(workerLaunches).values({
      backend: "local_docker",
      executionId,
      generation: 1,
      sessionId,
      slotReleasedAt: ago(20),
      ...(drained ? { drainRequestedAt: ago(ranS) } : {}),
    });
    await db.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId,
      leaseEpoch: 1,
      executionGeneration: 1,
      authRevision: 1,
      state: "exited",
      leaseExpiresAt: ago(20),
    });
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "long",
      ...(completed
        ? { status: "completed" as const }
        : {
            status: "interrupted" as const,
            terminalReason: reason,
          }),
      attemptId,
      startedAt: ago(ranS + 30),
      endedAt: ago(30),
    });
    await carriedOn(
      sessionId,
      inLine,
      completed ? "push_follow_up" : undefined,
    );
    return sessionId;
  }

  /** A session in line that ran long and gave no slot up. */
  async function newLongInLine(inLine: InLine = {}) {
    const sessionId = await insertUnassigned();
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "ran long",
      status: "completed",
      startedAt: ago(RAN_LONG_S + 90),
      endedAt: ago(30),
    });
    await db.insert(turns).values({
      sessionId,
      sequence: 2,
      message: "next",
      status: "queued",
      ...queued(inLine),
    });
    return sessionId;
  }

  /** A session in line that never ran. */
  async function shortInLine(inLine: InLine = {}) {
    const sessionId = await insertUnassigned();
    await db.insert(turns).values({
      sessionId,
      sequence: 1,
      message: "short",
      status: "queued",
      ...queued(inLine),
    });
    return sessionId;
  }

  /** The sessions the line read gives `planLaunches`, in the order it picks them. */
  const pickedInOrder = async () => {
    const line = await store.inspectDemand({ limit: 20 });
    const plan = planLaunches({
      seats: 20,
      slotLimit: SLOTS,
      owners: line.owners,
      waiting: line.waiting,
    });
    return plan.launches.map((launch) => `${launch.sessionId}`);
  };

  const reserve = (sessionId: string, slotLimit = SLOTS) =>
    store.reserveLaunch({
      ...SPEC,
      backend: "local_docker",
      now: NOW,
      sessionId,
      slotLimit,
    });
  const slotsHeld = async () =>
    (await store.inspectDemand({ limit: 0 })).activeExecutionCount;

  test("four slots, long turns hold three and a long session waits with no short session in line: it is planned the fourth slot and reserved it, long work in all four", async () => {
    for (let index = 0; index < 3; index += 1) await longTurnRunning();
    const fresh = await newLongInLine();

    const line = await store.inspectDemand({ limit: 20 });
    expect(
      line.waiting.map(({ sessionId, long }) => [`${sessionId}`, long]),
    ).toEqual([[fresh, true]]);
    const plan = planLaunches({
      seats: 1,
      slotLimit: 4,
      owners: line.owners,
      waiting: line.waiting,
    });
    expect(plan.launches.map((launch) => `${launch.sessionId}`)).toEqual([
      fresh,
    ]);

    expect(await reserve(fresh, 4)).not.toBeNull();
    expect(await slotsHeld()).toBe(4);
    // What refuses the next one is that no slot is free.
    expect(await reserve(await newLongInLine(), 4)).toBeNull();
  });

  test("ten slots and long turns hold seven: three turns that yielded come back into the three free slots, long work in all ten", async () => {
    for (let index = 0; index < 7; index += 1) await longTurnRunning();
    const yielded = [
      await yieldedInLine(RAN_LONG_S),
      await yieldedInLine(RAN_LONG_S),
      await yieldedInLine(RAN_LONG_S),
    ];

    const line = await store.inspectDemand({ limit: 20 });
    expect(
      line.waiting.map(({ sessionId, long, carriesYield }) => ({
        sessionId: `${sessionId}`,
        long,
        carriesYield,
      })),
    ).toEqual(
      expect.arrayContaining(
        yielded.map((sessionId) => ({
          sessionId,
          long: true,
          carriesYield: true,
        })),
      ),
    );
    // The line says who launches, and the three free slots go to them.
    const plan = planLaunches({
      seats: 3,
      slotLimit: SLOTS,
      owners: line.owners,
      waiting: line.waiting,
    });
    expect(plan.launches.map((launch) => `${launch.sessionId}`).sort()).toEqual(
      [...yielded].sort(),
    );

    for (const sessionId of yielded) {
      expect(await reserve(sessionId)).not.toBeNull();
    }
    expect(await slotsHeld()).toBe(10);
  });

  test("a session coming back is reserved no slot while every slot is held", async () => {
    for (let index = 0; index < SLOTS; index += 1) await longTurnRunning();
    const back = await yieldedInLine(RAN_LONG_S);

    expect(await reserve(back)).toBeNull();
  });

  test("six long turns run and one is away: new long work is read as long work that carries no yield, and reserved the seventh slot", async () => {
    for (let index = 0; index < 6; index += 1) await longTurnRunning();
    await yieldedInLine(RAN_LONG_S);
    const fresh = await newLongInLine();

    const line = await store.inspectDemand({ limit: 20 });
    expect(
      line.waiting.find((waits) => waits.sessionId === fresh),
    ).toMatchObject({ long: true });
    expect(
      line.waiting.find((waits) => waits.sessionId === fresh)?.carriesYield,
    ).toBeUndefined();

    expect(await reserve(fresh)).not.toBeNull();
    expect(await slotsHeld()).toBe(7);
  });

  test("what is carried back as long work: a turn that ran the long-turn time is, though its session is not long, and a short turn, a carried turn a person stopped and a session that may not launch are not", async () => {
    const longTurn = await yieldedInLine(SEAT_RULES.longTurnSec);
    const shortTurn = await yieldedInLine(SEAT_RULES.longTurnSec - 30);
    const stopped = await yieldedInLine(RAN_LONG_S);
    await db
      .update(turns)
      .set({ status: "interrupted", endedAt: new Date() })
      .where(and(eq(turns.sessionId, stopped), eq(turns.sequence, 2)));
    await yieldedInLine(RAN_LONG_S, {
      admissionState: "stopping",
    });

    const line = await store.inspectDemand({ limit: 20 });
    const read = new Map(
      line.waiting.map((waits) => [
        `${waits.sessionId}`,
        { long: waits.long, carriesYield: waits.carriesYield },
      ]),
    );
    // Long by its last turn too, as a turn's end reads it.
    expect(read.get(longTurn)).toEqual({ long: true, carriesYield: true });
    expect(read.get(shortTurn)).toEqual({
      long: false,
      carriesYield: undefined,
    });
    expect(read.get(stopped)).toEqual({ long: true, carriesYield: undefined });
    expect(read.size).toBe(3);
  });

  describe("two slots, a long turn holds one, and a session carrying a yielded turn on waits for the other", () => {
    const TWO = 2;
    const planned = async (seats = 1) => {
      const line = await store.inspectDemand({ limit: 20 });
      const plan = planLaunches({
        seats,
        slotLimit: TWO,
        owners: line.owners,
        waiting: line.waiting,
      });
      return plan.launches.map((launch) => `${launch.sessionId}`);
    };

    test("no one else is in line: it is planned the free slot and reserved it", async () => {
      await longTurnRunning();
      const back = await yieldedInLine(RAN_LONG_S);

      expect(await planned()).toEqual([back]);
      expect(await reserve(back, TWO)).not.toBeNull();
      expect(await slotsHeld()).toBe(2);
    });

    test("a short session in line is planned the free slot ahead of it, and it is planned the slot after", async () => {
      await longTurnRunning();
      const back = await yieldedInLine(RAN_LONG_S);
      const short = await insertUnassigned();

      expect(await planned()).toEqual([short]);
      expect(await planned(TWO)).toEqual([short, back]);
    });

    test("a person's turn in line is planned the free slot ahead of it", async () => {
      await longTurnRunning();
      await yieldedInLine(RAN_LONG_S);
      const person = await insertUnassigned();
      await db.insert(turns).values({
        sessionId: person,
        sequence: 1,
        message: "from a person",
        status: "queued",
        sentByPerson: true,
      });

      expect(await planned()).toEqual([person]);
    });

    test("only new long work is in line, and it got in line first: the free slot is planned to the session coming back and reserved by it, and the long work is planned the slot after", async () => {
      await longTurnRunning();
      const fresh = await newLongInLine({ waitedS: 600 });
      const back = await yieldedInLine(RAN_LONG_S, {}, { waitedS: 10 });

      expect(await planned()).toEqual([back]);
      expect(await planned(TWO)).toEqual([back, fresh]);
      expect(await reserve(back, TWO)).not.toBeNull();
      expect(await reserve(fresh, TWO)).toBeNull();
      expect(await slotsHeld()).toBe(2);
    });
  });

  describe("the line is read in the order it is picked in: short work, sessions coming back, new long work", () => {
    const ONE = "agent:one";

    test("one owner's source holds new long work first in line, a session coming back and a short session last: read one at a time, the short session, then the one coming back, then the long work", async () => {
      const fresh = await newLongInLine({ owner: ONE, waitedS: 600 });
      const back = await yieldedInLine(
        RAN_LONG_S,
        {},
        { owner: ONE, waitedS: 300 },
      );
      const short = await shortInLine({ owner: ONE, waitedS: 10 });

      const read: string[] = [];
      for (const expected of [short, back, fresh]) {
        const line = await store.inspectDemand({ limit: 1, excluding: read });
        expect(line.waiting.map((waits) => `${waits.sessionId}`)).toEqual([
          expected,
        ]);
        expect(line.truncated).toBe(expected !== fresh);
        read.push(expected);
      }
      expect(await pickedInOrder()).toEqual([short, back, fresh]);
    });

    test("no one else is in line: the session coming back is the one read and the one picked", async () => {
      const back = await yieldedInLine(RAN_LONG_S);

      const line = await store.inspectDemand({ limit: 1 });
      expect(line.waiting.map((waits) => `${waits.sessionId}`)).toEqual([back]);
      expect(line.truncated).toBe(false);
      expect(await pickedInOrder()).toEqual([back]);
      expect(await reserve(back)).not.toBeNull();
    });

    test("a person's turn was queued before the yield and runs ahead of the carried one: the session is still one coming back, behind a short session that came later and ahead of new long work that came first", async () => {
      const fresh = await newLongInLine({ waitedS: 600 });
      const back = await yieldedInLine(
        RAN_LONG_S,
        {},
        { waitedS: 300, personAhead: true },
      );
      const short = await shortInLine({ waitedS: 10 });

      const line = await store.inspectDemand({ limit: 20 });
      const mine = line.waiting.find((waits) => waits.sessionId === back);
      expect({ long: mine?.long, carriesYield: mine?.carriesYield }).toEqual({
        long: false,
        carriesYield: true,
      });
      expect(await pickedInOrder()).toEqual([short, back, fresh]);
    });

    test("read one at a time, a session coming back whose first queued turn is a person's is read after the short session and before new long work that came first", async () => {
      const fresh = await newLongInLine({ owner: ONE, waitedS: 600 });
      const back = await yieldedInLine(
        RAN_LONG_S,
        {},
        { owner: ONE, waitedS: 300, personAhead: true },
      );
      const short = await shortInLine({ owner: ONE, waitedS: 10 });

      const read: string[] = [];
      for (const expected of [short, back, fresh]) {
        const line = await store.inspectDemand({ limit: 1, excluding: read });
        expect(
          line.waiting.map((waits) => ({
            sessionId: `${waits.sessionId}`,
            long: waits.long,
            carriesYield: waits.carriesYield === true,
          })),
        ).toEqual([
          {
            sessionId: expected,
            long: expected === fresh,
            carriesYield: expected === back,
          },
        ]);
        read.push(expected);
      }
    });
  });

  describe("a long turn cut at its turn time on a worker drained for its replacement: its session comes back as one that yielded", () => {
    const readLine = async () =>
      new Map(
        (await store.inspectDemand({ limit: 20 })).waiting.map((waits) => [
          `${waits.sessionId}`,
          {
            long: waits.long,
            carriesYield: waits.carriesYield,
            order: lineOrderOf(waits),
          },
        ]),
      );

    test("the turn that carries it on keeps its place: behind a short session that came later and ahead of new long work that came first; with a person's turn queued ahead it moves from short work to coming back; a second short of the long-turn time it is short work", async () => {
      const fresh = await newLongInLine({ waitedS: 600 });
      const back = await ranLongInLine(RAN_LONG_S, {
        drained: true,
        waitedS: 300,
      });
      const short = await shortInLine({ waitedS: 10 });

      expect(await pickedInOrder()).toEqual([short, back, fresh]);

      const personAhead = await ranLongInLine(RAN_LONG_S, {
        drained: true,
        personAhead: true,
      });
      const shortTurn = await ranLongInLine(SEAT_RULES.longTurnSec - 1, {
        drained: true,
      });
      const read = await readLine();
      expect(read.get(back)).toEqual({
        long: true,
        carriesYield: true,
        order: 1,
      });
      expect(read.get(personAhead)).toEqual({
        long: false,
        carriesYield: true,
        order: 1,
      });
      expect(read.get(shortTurn)).toEqual({
        long: false,
        carriesYield: undefined,
        order: 0,
      });
    });

    test("a long turn cut at its turn time whose worker gave its slot back at the turn's end on its own waits as other long work, as before: behind new long work that came first", async () => {
      const fresh = await newLongInLine({ waitedS: 600 });
      const gaveBack = await ranLongInLine(RAN_LONG_S, {
        drained: false,
        waitedS: 300,
      });
      const short = await shortInLine({ waitedS: 10 });

      expect(await pickedInOrder()).toEqual([short, fresh, gaveBack]);

      const personAhead = await ranLongInLine(RAN_LONG_S, {
        drained: false,
        personAhead: true,
      });
      const read = await readLine();
      expect(read.get(gaveBack)).toEqual({
        long: true,
        carriesYield: undefined,
        order: 2,
      });
      expect(read.get(personAhead)).toEqual({
        long: false,
        carriesYield: undefined,
        order: 0,
      });
    });

    test("a long turn stopped because its worker was told to stop comes back as one that yielded, with no drain on its launch", async () => {
      const left = await ranLongInLine(RAN_LONG_S, {
        drained: false,
        reason: TURN_WORKER_DRAINED_REASON,
      });

      expect((await readLine()).get(left)).toEqual({
        long: true,
        carriesYield: true,
        order: 1,
      });
    });

    test("a long turn that completed on a drained worker carries nothing on: its follow-up waits behind new long work that came first", async () => {
      const fresh = await newLongInLine({ waitedS: 600 });
      const followUp = await ranLongInLine(RAN_LONG_S, {
        drained: true,
        completed: true,
        waitedS: 300,
      });

      expect(await pickedInOrder()).toEqual([fresh, followUp]);
      expect((await readLine()).get(followUp)).toEqual({
        long: true,
        carriesYield: undefined,
        order: 2,
      });
    });

    test("the seat rule holds: it counts as long work, keeps no seat a yield entrusted, and asks no running turn to yield, where the same session given back on its own would", async () => {
      const ME = "agent:me";
      const drained = await ranLongInLine(RAN_LONG_S, {
        drained: true,
        owner: "agent:drained",
      });
      const drainedPerson = await ranLongInLine(RAN_LONG_S, {
        drained: true,
        owner: "agent:drained-person",
        personAhead: true,
      });
      const gaveBackPerson = await ranLongInLine(RAN_LONG_S, {
        drained: false,
        owner: "agent:gave-back-person",
        personAhead: true,
      });
      const line = await store.inspectDemand({ limit: 20 });
      const now = new Date();
      const waitsOf = (sessionId: string) =>
        line.waiting.filter((waits) => waits.sessionId === sessionId);

      expect(waitsOf(drained)).toMatchObject([{ long: true }]);
      expect(
        line.waiting.map((waits) => waits.gaveSlotByYield ?? false),
      ).toEqual([false, false, false]);
      expect(entrustedSeats(line.waiting, now)).toBe(0);

      const running = parseSessionId(crypto.randomUUID());
      const asks = (sessionId: string) =>
        yieldsWanted({
          enabled: true,
          afterMs: 0,
          askAfterWaitMs: 0,
          holdMs: 0,
          slotLimit: SLOTS,
          ownerSharePercent: SEAT_RULES.ownerSharePercent,
          free: 0,
          returning: 0,
          owners: [
            {
              owner: queueOwnerKeySchema.parse(ME),
              running: 7,
              releasedAt: null,
              lastSource: null,
            },
          ],
          waiting: waitsOf(sessionId),
          turns: [
            {
              sessionId: running,
              owner: queueOwnerKeySchema.parse(ME),
              source: queueSourceKeySchema.parse("chat"),
              ranMs: RAN_LONG_S * 1_000,
              asked: false,
              requestedAt: ago(RAN_LONG_S),
              yieldedRecently: false,
            },
          ],
          now,
        }).ask;
      expect(asks(drained)).toEqual([]);
      expect(asks(drainedPerson)).toEqual([]);
      expect(asks(gaveBackPerson)).toEqual([running]);
    });
  });
});

describe("what makes work long: the last turn alone, within a day", () => {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);

  /**
   * A session in line whose finished turns ran `[ranS, endedAgoS, reason]`
   * in this order, and a turn queued after them.
   */
  async function finished(
    spans: readonly (readonly [number, number, string?])[],
  ): Promise<string> {
    const sessionId = await insertUnassigned();
    for (const [index, [ranS, endedAgoS, reason]] of spans.entries()) {
      await db.insert(turns).values({
        sessionId,
        sequence: index + 1,
        message: `turn ${index + 1}`,
        status: reason === undefined ? "completed" : "failed",
        terminalReason: reason ?? null,
        startedAt: ago(endedAgoS + ranS),
        endedAt: ago(endedAgoS),
      });
    }
    await db.insert(turns).values({
      sessionId,
      sequence: spans.length + 1,
      message: "next",
      status: "queued",
    });
    return sessionId;
  }

  const longOf = async () =>
    new Map(
      (await store.inspectDemand({ limit: 20 })).waiting.map((waits) => [
        `${waits.sessionId}`,
        waits.long,
      ]),
    );

  test("a session whose turns ran thirty-four minutes in the day, each under the long-turn time, is short work; its last turn past the long-turn time makes it long", async () => {
    const under = SEAT_RULES.longTurnSec - 10;
    const many = Array.from(
      { length: 7 },
      (_, index) => [under, (7 - index) * 600] as const,
    );
    expect(7 * under).toBeGreaterThan(1_800);
    const short = await finished(many);
    const long = await finished([
      ...many,
      [SEAT_RULES.longTurnSec + 1, 30] as const,
    ]);

    const read = await longOf();
    expect(read.get(short)).toBe(false);
    expect(read.get(long)).toBe(true);
  });

  test("a last turn that ran the long-turn time tells only within a day: ended a minute inside the day it is long work, a minute past the day short", async () => {
    expect(SEAT_RULES.longWorkWindowSec).toBe(86_400);
    const inside = await finished([[SEAT_RULES.longTurnSec + 60, 86_340]]);
    const past = await finished([[SEAT_RULES.longTurnSec + 60, 86_460]]);

    const read = await longOf();
    expect(read.get(inside)).toBe(true);
    expect(read.get(past)).toBe(false);
  });

  test("a turn that timed out before its engine had any input ran nothing: the turn before it tells, however long the timed-out turn was open", async () => {
    const shortBefore = await finished([
      [60, 900],
      [SEAT_RULES.longTurnSec + 100, 30, TURN_TIMEOUT_BEFORE_INPUT_REASON],
    ]);
    const longBefore = await finished([
      [SEAT_RULES.longTurnSec + 100, 900],
      [10, 30, TURN_TIMEOUT_BEFORE_INPUT_REASON],
    ]);

    const read = await longOf();
    expect(read.get(shortBefore)).toBe(false);
    expect(read.get(longBefore)).toBe(true);
  });
});

describe("the running turns a yield is asked of: when their work was asked for, and whether their session yielded just now", () => {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1_000);

  /**
   * A session whose worker holds a slot and runs a turn that started
   * `ranS` ago, after the turns in `before`.
   */
  async function running(
    ranS: number,
    turn: Partial<typeof turns.$inferInsert> = {},
    before: (typeof turns.$inferInsert)[] = [],
  ) {
    const sessionId = crypto.randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: "owner-a",
      repoUrl: "https://example.invalid/repo.git",
      branch: `session/${sessionId}`,
    });
    const executionId = `exec-${sessionId}`;
    await seedLaunch(executionId, sessionId, "local_docker");
    const attemptId = `attempt-${sessionId}`;
    await db.insert(attempts).values({
      id: attemptId,
      sessionId,
      executionId,
      leaseEpoch: 0,
      executionGeneration: 1,
      authRevision: 0,
      state: "running",
      leaseExpiresAt: new Date(Date.now() + 600_000),
    });
    await db
      .update(workerLaunches)
      .set({ claimedAttemptId: attemptId })
      .where(eq(workerLaunches.executionId, executionId));
    for (const earlier of before) {
      await db.insert(turns).values({ ...earlier, sessionId });
    }
    await db.insert(turns).values({
      sessionId,
      sequence: before.length + 1,
      message: "running",
      status: "running",
      attemptId,
      startedAt: ago(ranS),
      ...turn,
    });
    return sessionId;
  }

  /** A turn of the session that ran and yielded, `endedAgoS` ago. */
  const yielded = (
    sequence: number,
    endedAgoS: number,
    over: Partial<typeof turns.$inferInsert> = {},
  ) =>
    ({
      sessionId: "",
      sequence,
      message: `turn ${sequence}`,
      status: "interrupted",
      terminalReason: TURN_SLOT_YIELDED_REASON,
      startedAt: ago(endedAgoS + SEAT_RULES.longTurnSec + 60),
      endedAt: ago(endedAgoS),
      ...over,
    }) satisfies typeof turns.$inferInsert;

  const listed = async () =>
    new Map(
      (await store.runningTurns({ backend: "local_docker", afterSec: 0 })).map(
        (turn) => [`${turn.sessionId}`, turn],
      ),
    );

  test("a turn carried on twice is asked for when the first turn of the chain was, and a turn of its own when it got in line", async () => {
    const firstAsked = ago(7_200);
    const chain = await running(
      400,
      {
        queueSince: ago(500),
        requesterAuth: { carried_from: { turn: "2", reason: "boundary_stop" } },
      },
      [
        yielded(1, 3_000, { queueSince: firstAsked }),
        yielded(2, 500, {
          queueSince: ago(3_000),
          requesterAuth: {
            carried_from: { turn: "1", reason: "boundary_stop" },
          },
        }),
      ],
    );
    const ownAsked = ago(900);
    const own = await running(800, { queueSince: ownAsked });

    const read = await listed();
    const near = (actual: Date | undefined, expected: Date) =>
      Math.abs((actual?.getTime() ?? 0) - expected.getTime());
    expect(near(read.get(chain)?.requestedAt, firstAsked)).toBeLessThan(1_000);
    expect(near(read.get(own)?.requestedAt, ownAsked)).toBeLessThan(1_000);
  });

  test("a session that yielded 29 minutes 59 seconds ago yielded just now; one that yielded 30 minutes and a second ago, or never, did not", async () => {
    expect(SEAT_RULES.yieldedRecentlyMs).toBe(1_800_000);
    const inside = await running(400, {}, [yielded(1, 1_799)]);
    const past = await running(400, {}, [yielded(1, 1_801)]);
    const never = await running(400);
    // A turn that ended another way is no yield.
    const otherEnd = await running(400, {}, [
      yielded(1, 60, { status: "completed", terminalReason: null }),
    ]);

    const read = await listed();
    expect(read.get(inside)?.yieldedRecently).toBe(true);
    expect(read.get(past)?.yieldedRecently).toBe(false);
    expect(read.get(never)?.yieldedRecently).toBe(false);
    expect(read.get(otherEnd)?.yieldedRecently).toBe(false);
  });
});

function sha256(value: string): Uint8Array {
  return createHash("sha256").update(value, "utf8").digest();
}
