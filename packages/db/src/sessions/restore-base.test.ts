import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../checkpoints/checkpoint-store.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { checkpoints, events, sessions } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { noticeIfRefused } from "./restore-failures.ts";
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
        commits: 3,
        branches: 0,
        stashes: 0,
      },
    };

    await gateway.ready(worker.principal, report);
    await gateway.ready(worker.principal, report);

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
        commits: 3,
        branches: 0,
        stashes: 0,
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
});

describe("a session its repository refused", () => {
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

    expect(told).toEqual([
      { sessionId: worker.sessionId, checkpointRevision: 0 },
    ]);
  });
});
