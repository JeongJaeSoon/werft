import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../checkpoints/checkpoint-store.ts";
import { createPostgresWorkerUnitOfWork } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { checkpoints, events, sessions } from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession, claimLaunch, sendInput } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import {
  noticeIfRefused,
  RESTORE_FAILURE_LIMIT,
  startupFailedAttention,
} from "./restore-failures.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: randomUUID(),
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

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG, {
    checkpoints: { verify: async () => ({ status: "verified" }) },
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

/** A worker whose first turn ended with checkpoint 0. */
async function checkpointed() {
  const worker = await claimedSession(db, gateway, { ownerId: randomUUID() });
  await gateway.nextInput(worker.principal, worker.scope);
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: "fin",
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision: 0,
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: createHash("sha256").update("m").digest("hex"),
    },
  });
  return worker;
}

const basis = (worker: Awaited<ReturnType<typeof checkpointed>>) =>
  createPostgresCheckpointStore(db).checkpointBasis?.({
    sessionId: worker.sessionId,
    attemptId: worker.scope.attempt_id,
  } as never);

describe("a restore onto a replaced base", () => {
  test("is recorded once, keeps the old checkpoint, and moves what the next is counted against", async () => {
    const worker = await checkpointed();
    expect((await basis(worker))?.replacedBase).toBeUndefined();
    const report = {
      ...worker.scope,
      restored_revision: 0,
      replaced_base: {
        revision: 0,
        conflicts: 1,
        kept: 2,
        staged: 4,
        commits: 3,
        branches: 0,
        stashes: 0,
        lost: { branches: ["side"], count: 2 },
      },
    };

    await gateway.ready(worker.principal, report);
    await gateway.ready(worker.principal, report);

    // A whole checkpoint cannot have been restored onto a replaced base.
    expect((await basis(worker))?.replacedBase).toBeUndefined();
    await db
      .update(checkpoints)
      .set({ remoteBaseCommit: "0".repeat(40) })
      .where(eq(checkpoints.sessionId, worker.sessionId));

    const told = await db
      .select({ payload: events.payload })
      .from(events)
      .where(sql`${events.payload}->>'subtype' = 'workspace_base_missing'`);
    expect(told.map(({ payload }) => payload)).toEqual([
      {
        type: "system",
        subtype: "workspace_base_missing",
        restored_revision: 0,
        attempt_id: worker.scope.attempt_id,
        conflicts: 1,
        kept: 2,
        staged: 4,
        commits: 3,
        branches: 0,
        stashes: 0,
        lost: { branches: ["side"], count: 2 },
      },
    ]);
    const [row] = await db
      .select({ retired: checkpoints.contextRetiredAt })
      .from(checkpoints)
      .where(
        and(
          eq(checkpoints.sessionId, worker.sessionId),
          eq(checkpoints.revision, 0),
        ),
      );
    expect(row?.retired).toBeInstanceOf(Date);
    expect((await basis(worker))?.replacedBase).toBe(true);
  });

  test("is told to the thread", async () => {
    const worker = await checkpointed();
    const told = spyOn(
      slackSessionThreadNotices,
      "enqueueWorkspaceReplacedNotices",
    );
    const replacedBase = {
      conflicts: 1,
      kept: 0,
      staged: 0,
      commits: 0,
      branches: 0,
      stashes: 0,
    };

    await gateway.ready(worker.principal, {
      ...worker.scope,
      restored_revision: 0,
      replaced_base: { revision: 0, ...replacedBase },
    });

    expect(told.mock.calls.map(([, input]) => input)).toEqual([
      { sessionId: worker.sessionId, restoredRevision: 0, replacedBase },
    ]);
    told.mockRestore();
  });
});

describe("a session its repository refused", () => {
  test("is told to the thread when the exit stops it", async () => {
    const worker = await checkpointed();
    const gone = (executionId: string) =>
      createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId,
        now: new Date(),
      });
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "idle",
    });
    await gone(worker.executionId);
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    await sendInput(
      db,
      { ownerId: session?.ownerId ?? "" },
      worker.sessionId,
      "needs the restore",
    );
    // The last failure the session is allowed.
    await db
      .update(sessions)
      .set({ restoreFailureCount: RESTORE_FAILURE_LIMIT - 1 })
      .where(eq(sessions.id, worker.sessionId));
    const told = spyOn(
      slackSessionThreadNotices,
      "enqueueRemoteBaseRefusedNotices",
    );
    const next = await claimLaunch(db, gateway, worker.sessionId);
    await gateway.release(next.worker.principal, {
      ...next.worker.scope,
      reason: "remote_base_refused",
    });
    await gone(next.worker.executionId);

    expect(told.mock.calls.map(([, input]) => input)).toEqual([
      {
        sessionId: worker.sessionId,
        checkpointRevision: 0,
        restoreSuccessCount: 1,
      },
    ]);
    told.mockRestore();
  });

  test("is told again when a restore succeeded since the last refusal", async () => {
    const worker = await checkpointed();
    const gone = (executionId: string) =>
      createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId,
        now: new Date(),
      });
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "idle",
    });
    await gone(worker.executionId);
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, worker.sessionId));
    const nextWorker = async (text: string) => {
      await sendInput(
        db,
        { ownerId: session?.ownerId ?? "" },
        worker.sessionId,
        text,
      );
      return (await claimLaunch(db, gateway, worker.sessionId)).worker;
    };
    const restored = await nextWorker("restores");
    await gateway.ready(restored.principal, {
      ...restored.scope,
      restored_revision: 0,
    });
    await gateway.release(restored.principal, {
      ...restored.scope,
      reason: "idle",
    });
    await gone(restored.executionId);
    await db
      .update(sessions)
      .set({ restoreFailureCount: RESTORE_FAILURE_LIMIT - 1 })
      .where(eq(sessions.id, worker.sessionId));
    const told = spyOn(
      slackSessionThreadNotices,
      "enqueueRemoteBaseRefusedNotices",
    );
    const refused = await nextWorker("is refused");
    await gateway.release(refused.principal, {
      ...refused.scope,
      reason: "remote_base_refused",
    });
    await gone(refused.executionId);

    expect(told.mock.calls.map(([, input]) => input)).toEqual([
      {
        sessionId: worker.sessionId,
        checkpointRevision: 0,
        // The session's first worker, and the one that restored.
        restoreSuccessCount: 2,
      },
    ]);
    told.mockRestore();
  });

  test("tells its thread only when that is why it stopped", async () => {
    const worker = await checkpointed();
    const told: unknown[] = [];
    const notices = {
      enqueueRemoteBaseRefusedNotices: async (_: unknown, input: unknown) => {
        told.push(input);
        return 1;
      },
    } as unknown as SessionThreadNotices;
    const stoppedAs = async (restoreFailureReason: string) => {
      await db
        .update(sessions)
        .set({ restoreFailureReason })
        .where(eq(sessions.id, worker.sessionId));
      await noticeIfRefused(db, notices, worker.sessionId, "recovery_required");
    };

    await stoppedAs("execution_gone");
    expect(told).toEqual([]);
    await stoppedAs("remote_base_refused");
    await stoppedAs("remote_base_refused:docs");
    // A worker's own words, which no thread is shown.
    await stoppedAs("remote_base_refused:<!channel> hello");

    const one = {
      sessionId: worker.sessionId,
      checkpointRevision: 0,
      restoreSuccessCount: 1,
    };
    expect(told).toEqual([one, { ...one, attachedId: "docs" }, one]);
  });

  test.each([
    ["remote_base_refused", {}],
    ["remote_base_refused:docs", { repository_id: "docs" }],
    ["remote_base_refused:not an id", {}],
  ])("the session says which repository refused (%s)", (reason, named) => {
    expect(
      startupFailedAttention({
        admissionState: "recovery_required",
        checkpointPendingReason: null,
        checkpointRevision: 0,
        contextResetCheckpointRevision: null,
        restoreFailureCount: RESTORE_FAILURE_LIMIT,
        restoreFailureReason: reason,
        restoreRetryAt: null,
        status: "failed",
        workerWaitSince: null,
      }),
    ).toEqual({
      code: "RESTORE_FAILED",
      reason: "remote_base_refused",
      failures: RESTORE_FAILURE_LIMIT,
      retry_at: null,
      ...named,
    });
  });
});
