import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SseEvent } from "@werft-ai/contracts";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresSessionReader,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { events, receipts, sessions, workerLaunches } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import {
  claimLaunch,
  queuedSession,
  sampleAppCatalog,
} from "../testing/sessions.ts";
import { fixtureRelease, TEST_MODEL } from "../testing/spec-pins.ts";
import {
  CONTEXT_GAP_RECEIPT_ERROR,
  LOST_CHECKPOINT_RECEIPT_ERROR,
  logCutStartup,
  startFailure,
} from "./start-failures.ts";

// Words no reader is told, whoever put them there.
const SAID = "volume left-behind on host.example.invalid:5000";

let client: PGlite;
let db: Database;
let logged: Array<Record<string, unknown>>;
const caller = testCaller(randomUUID());

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  logged = [];
}, 60_000);

afterEach(async () => {
  await client.close();
});

const logger = {
  info() {},
  error() {},
  debug() {},
  warn: (_: string, fields?: Record<string, unknown>) => {
    logged.push(fields ?? {});
  },
};
const gatewayOn = (models: readonly string[]) =>
  testWorkerGateway(db, sampleAppCatalog(models), {
    work: createPostgresWorkerUnitOfWork(db, { logger } as never),
  });

const queued = async () =>
  queuedSession(db, {
    principal: caller,
    agentReleaseId: await fixtureRelease(db),
  });

async function readBack(sessionId: string) {
  const reader = createPostgresSessionReader(db);
  const page = await reader.readEvents(caller.ownerId, sessionId, {
    limit: 100,
    maxBytes: 1024 * 1024,
  });
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .orderBy(asc(receipts.createdAt));
  const read = await Promise.all(
    rows.map(({ id }) => reader.getReceipt(caller.ownerId, id)),
  );
  const session = await reader.getSession(caller.ownerId, sessionId);
  return {
    events: (page?.items ?? []).map((item: SseEvent) => item.data.data),
    receipts: read,
    all: JSON.stringify([page, read, session]),
  };
}

/** What the database holds of the session for its readers, as text. */
const stored = async () =>
  JSON.stringify([
    await db.select().from(events).orderBy(asc(events.id)),
    await db.select().from(receipts).orderBy(asc(receipts.id)),
  ]);

describe("[보안] work that could not start", () => {
  test("says which kind of failure it was in one sentence, and the launch keeps the backend's words", async () => {
    const sessionId = await queued();
    const launch = await launchSession(db, { sessionId });
    const store = createPostgresSchedulerStore(db, {
      connectForLock: () => Promise.reject(new Error("no pass here")),
      sessionBudget: { costUsd: 1_000, tokens: null },
    });
    expect(
      await store.recordLaunchFailure(launch, {
        error: SAID,
        expectedAttempts: 0,
        expectedCount: 0,
        quarantine: true,
        retryDelayMs: 0,
      }),
    ).toBe("quarantined");

    const read = await readBack(sessionId);
    expect(read.receipts).toMatchObject([
      { status: "failed", error: startFailure("LAUNCH_FAILED") },
    ]);
    expect(read.events.at(-1)).toMatchObject({
      phase: "failed",
      ...startFailure("LAUNCH_FAILED"),
      failed_turn_count: 1,
    });
    expect([await stored(), read.all].join()).not.toContain(SAID);
    const [row] = await db
      .select({ error: workerLaunches.lastLaunchError })
      .from(workerLaunches);
    expect(row?.error).toBe(SAID);
  }, 60_000);

  test("whose model or connection is gone says so, and the log says which with the session and the attempt", async () => {
    const sessionId = await queued();
    await expect(
      claimLaunch(db, gatewayOn(["another-model"]), sessionId),
    ).rejects.toMatchObject({ code: "CATALOG_MISMATCH" });
    const read = await readBack(sessionId);
    expect(read.events.at(-1)).toMatchObject({
      phase: "failed",
      ...startFailure("CATALOG_MISMATCH"),
    });
    expect(logged).toEqual([
      {
        event: "session.start_failed",
        session_id: sessionId,
        execution_id: expect.any(String),
        launch_attempts: 1,
        detail: expect.stringContaining(TEST_MODEL),
      },
    ]);
  }, 60_000);

  test("whose worker ended before it was ready says only that, and the log has its words", async () => {
    const sessionId = await queued();
    const gateway = gatewayOn([TEST_MODEL]);
    const { claimed, worker } = await claimLaunch(db, gateway, sessionId);
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: `Workspace preparation failed: ${SAID}`,
    });
    await confirmExecutionGone(db, worker.executionId);

    const read = await readBack(sessionId);
    expect(read.events).toContainEqual(
      expect.objectContaining({
        subtype: "startup_failed",
        reason: "worker_failed",
        failures: 1,
      }),
    );
    expect([await stored(), read.all].join()).not.toContain(SAID);
    expect(logged).toEqual([
      {
        event: "session.start_failed",
        session_id: sessionId,
        attempt_id: claimed.attempt_id,
        detail: expect.stringContaining(SAID),
      },
    ]);
  }, 60_000);
});

test("only a release that cut a start is logged as one: resuming or restoring, and not for a drain", () => {
  const attemptId = randomUUID();
  const fence = { sessionId: randomUUID(), attemptId };
  for (const [admissionState, restoreAttemptId, drained, says] of [
    ["resuming", null, false, true],
    ["active", attemptId, false, true],
    ["active", randomUUID(), false, false],
    ["active", null, false, false],
    ["resuming", attemptId, true, false],
    ["active", null, true, false],
  ] as const) {
    logged = [];
    logCutStartup(logger as never, { admissionState, restoreAttemptId }, {
      fence,
      drained,
      reason: SAID,
    } as never);
    expect([admissionState, restoreAttemptId, drained, logged]).toEqual([
      admissionState,
      restoreAttemptId,
      drained,
      says
        ? [
            {
              event: "session.start_failed",
              session_id: fence.sessionId,
              attempt_id: attemptId,
              detail: SAID,
            },
          ]
        : [],
    ]);
  }
});

describe("[보안] a failed start an earlier build stored", () => {
  const RECEIPTS = [
    ["create_session", "LAUNCH_FAILED"],
    ["append_message", "LAUNCH_FAILED"],
    ["create_session", "CATALOG_MISMATCH"],
    ["resume", "LAUNCH_FAILED"],
    ["resume", "CATALOG_MISMATCH"],
    ["resume", "CHECKPOINT_UNAVAILABLE"],
    ["resume", "RECOVERY_REQUIRED"],
  ] as const;

  const insert = async (
    sessionId: string,
    operation: string,
    error: { code: string; message: string },
  ) => {
    const id = randomUUID();
    await db.insert(receipts).values({
      id,
      ownerId: caller.ownerId,
      operation,
      targetRef: { session_id: sessionId, turn_id: null, request_id: null },
      status: "failed",
      error,
    });
    return id;
  };
  const errorRead = async (id: string) =>
    (await createPostgresSessionReader(db).getReceipt(caller.ownerId, id))
      ?.error;

  test("reads as the same sentence, the row as it was", async () => {
    const sessionId = await queued();
    for (const [operation, code] of RECEIPTS) {
      const id = await insert(sessionId, operation, { code, message: SAID });
      expect([operation, await errorRead(id)]).toEqual([
        operation,
        startFailure(code),
      ]);
    }
    await db.insert(events).values(
      [
        {
          type: "status",
          payload: { phase: "failed", code: "LAUNCH_FAILED", message: SAID },
        },
        {
          type: "status",
          payload: {
            phase: "failed",
            resume_failed: { code: "CHECKPOINT_UNAVAILABLE", message: SAID },
          },
        },
        {
          type: "system",
          payload: {
            type: "system",
            subtype: "startup_failed",
            reason: SAID,
            failures: 1,
          },
        },
        {
          type: "system",
          payload: {
            type: "system",
            subtype: "checkpoint_restore_failed",
            reason: "incompatible_checkpoint",
            detail: SAID,
            failures: 1,
          },
        },
      ].map((event) => ({ sessionId, ...event })),
    );
    await db
      .update(sessions)
      .set({ restoreFailureCount: 1, restoreFailureReason: SAID })
      .where(eq(sessions.id, sessionId));
    const before = await stored();
    expect(before).toContain(SAID);

    const read = await readBack(sessionId);
    expect(read.all).not.toContain(SAID);
    expect(read.events.slice(-4)).toEqual([
      { phase: "failed", ...startFailure("LAUNCH_FAILED") },
      {
        phase: "failed",
        resume_failed: startFailure("CHECKPOINT_UNAVAILABLE"),
      },
      expect.objectContaining({ reason: "worker_failed", failures: 1 }),
      expect.objectContaining({
        reason: "incompatible_checkpoint",
        failures: 1,
      }),
    ]);
    expect(await stored()).toBe(before);
  }, 60_000);

  test("leaves the errors of anything else as they are", async () => {
    const sessionId = await queued();
    for (const [operation, error] of [
      ["resume", CONTEXT_GAP_RECEIPT_ERROR],
      ["resume", LOST_CHECKPOINT_RECEIPT_ERROR],
      ["resume", { code: "CONTROL_SUPERSEDED", message: "superseded" }],
      ["create_session", { code: "INTERNAL_ERROR", message: "a turn's end" }],
      ["push", { code: "CATALOG_MISMATCH", message: "the push's own" }],
    ] as const) {
      const id = await insert(sessionId, operation, error);
      expect(await errorRead(id)).toEqual(error);
    }
    const status = {
      phase: "failed",
      code: "INTERNAL_ERROR",
      message: "its own",
      resume_failed: { code: "CONTROL_SUPERSEDED", message: "superseded" },
    };
    await db
      .insert(events)
      .values({ sessionId, type: "status", payload: status });
    expect((await readBack(sessionId)).events.at(-1)).toEqual(status);
  }, 60_000);
});
