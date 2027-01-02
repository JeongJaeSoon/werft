import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { checkpoints, sessions } from "../schema.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import {
  launchSession,
  relaunchSession,
  type TestLaunch,
} from "../testing/launches.ts";
import { claimedSession } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { applyContextRestart } from "./context-restart.ts";
import { createPostgresRepositoryPins } from "./repository-attachments.ts";

// A checkpoint whose bundles leave out what the session's remote has: the
// verdict names its first remote base commit, finalize records it on the
// row, and a claim leaves the session to a worker that fetches it.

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
// What the next verified checkpoint names as its remote base, if anything.
let verdictBase: string | undefined;
let verdictAttached = false;

beforeEach(async () => {
  verdictAttached = false;
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  verdictBase = undefined;
  gateway = testWorkerGateway(db, CATALOG, {
    checkpoints: {
      async verify() {
        return {
          status: "verified",
          ...(verdictBase === undefined
            ? {}
            : { remoteBaseCommit: verdictBase }),
          ...(verdictAttached && { remoteBaseAttached: ["docs"] }),
        };
      },
    },
  });
}, 60_000);

afterEach(async () => {
  await client.close();
});

/**
 * A session whose first turn ended with checkpoint 0, its worker gone, and a
 * new input waiting. The checkpoint goes with the turn's finalize, or after
 * it onto the turn that ended.
 */
async function checkpointed(commit: "finalize" | "after" = "finalize") {
  const ownerId = randomUUID();
  const worker = await claimedSession(db, gateway, { ownerId });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const checkpoint = {
    revision: 0,
    manifest_ref: `sessions/${worker.sessionId}/checkpoints/0000000000/${worker.scope.attempt_id}/${randomUUID().replaceAll("-", "")}/manifest.json`,
    manifest_sha256: createHash("sha256").update(randomUUID()).digest("hex"),
  };
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: "1",
    finalize_key: "fin",
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: commit === "finalize" ? checkpoint : null,
  });
  if (commit === "after") {
    await gateway.commitCheckpoint(worker.principal, {
      ...worker.scope,
      turn_id: "1",
      checkpoint,
    });
  }
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: { ownerId },
    sessionId: worker.sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message: "after the worker went",
    limits: { storageLimitBytes: 1e15 },
  });
  expect(appended.outcome).toBe("accepted");
  return worker.sessionId;
}

async function remoteBaseOf(sessionId: string) {
  const [row] = await db
    .select({ remoteBaseCommit: checkpoints.remoteBaseCommit })
    .from(checkpoints)
    .where(
      and(eq(checkpoints.sessionId, sessionId), eq(checkpoints.revision, 0)),
    );
  return row?.remoteBaseCommit;
}

/** One launch of the session, which a worker may claim more than once. */
async function launched(
  sessionId: string,
  launch: Promise<TestLaunch> = launchSession(db, { sessionId }),
) {
  const { executionId, generation, nonce } = await launch;
  return (capabilities?: WorkerCapabilities) =>
    gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
        ...(capabilities === undefined ? {} : { capabilities }),
      },
    );
}

describe("a checkpoint with a remote base", () => {
  test("finalize, or a commit after it, records the remote base commit its verdict names, and none for a verdict without one", async () => {
    const base = randomBytes(20).toString("hex");
    verdictBase = base;
    const finalized = await checkpointed();
    const committed = await checkpointed("after");
    verdictBase = undefined;
    const whole = await checkpointed();

    expect(await remoteBaseOf(finalized)).toBe(base);
    expect(await remoteBaseOf(committed)).toBe(base);
    expect(await remoteBaseOf(whole)).toBeNull();
  });

  test("a worker that cannot fetch a remote base is not handed a session that needs one", async () => {
    verdictBase = randomBytes(20).toString("hex");
    const sessionId = await checkpointed();
    const claim = await launched(sessionId);

    await expect(claim()).rejects.toThrow("does not fetch a remote base yet");

    // The refusal consumed nothing: the next launch is claimed by a worker that can.
    const next = await launched(sessionId, relaunchSession(db, sessionId));
    expect(await next({ remote_base_restore: true })).toMatchObject({
      restore: { revision: 0 },
    });
  });

  test("a worker that fetches only the session's own repository is not handed a session that needs an attached one's, however it was committed", async () => {
    verdictBase = randomBytes(20).toString("hex");
    verdictAttached = true;
    for (const commit of ["finalize", "after"] as const) {
      const sessionId = await checkpointed(commit);
      const claim = await launched(sessionId);

      await expect(claim({ remote_base_restore: true })).rejects.toThrow(
        "history a repository it attached has",
      );
      const next = await launched(sessionId, relaunchSession(db, sessionId));
      expect(
        await next({ remote_base_restore: true, attached_base_restore: true }),
      ).toMatchObject({ restore: { revision: 0 } });
    }
  });

  test("a pin that failed is taken over by what a worker fetched only where the checkpoint needs the repository", async () => {
    verdictBase = randomBytes(20).toString("hex");
    verdictAttached = true;
    const claim = await launched(await checkpointed());
    const claimed = await claim({
      remote_base_restore: true,
      attached_base_restore: true,
    });
    const sessionId = claimed.session_id;
    const fence = {
      sessionId,
      attemptId: claimed.attempt_id,
      leaseEpoch: claimed.lease_epoch,
      executionGeneration: claimed.execution_generation,
      authRevision: claimed.auth_revision,
    };
    const pins = createPostgresRepositoryPins(db);
    const [first, second] = ["a", "b"].map((digit) => digit.repeat(40)) as [
      string,
      string,
    ];
    const both = (commit: string) =>
      ["docs", "tools"].map((repositoryId) => ({ repositoryId, commit }));
    await pins.pin(fence, both(first));
    await pins.pin(fence, [], both(first));
    expect(await pins.list(sessionId)).toEqual(new Map());
    expect(await pins.neededByCheckpoint(sessionId)).toEqual(new Set(["docs"]));

    const kept = new Map([["docs", second]]);
    expect(await pins.pin(fence, both(second))).toEqual({
      outcome: "ok",
      pins: kept,
    });
    expect(await pins.restoreFailures(sessionId)).toEqual(
      new Map([["tools", first]]),
    );
    // In force again, it is written once like any other.
    await pins.pin(fence, both(first));
    expect(await pins.list(sessionId)).toEqual(kept);
  });

  test("what the older checkpoint a restore may fall back to needs of a repository is needed too", async () => {
    verdictBase = randomBytes(20).toString("hex");
    verdictAttached = true;
    const sessionId = await checkpointed();
    const [older] = await db
      .select()
      .from(checkpoints)
      .where(eq(checkpoints.sessionId, sessionId));
    if (!older) throw new Error("checkpoint vanished");
    await db.insert(checkpoints).values({
      ...older,
      revision: 1,
      parentRevision: 0,
      manifestRef: `${older.manifestRef}-1`,
      remoteBaseAttached: null,
    });
    const pointAt = (checkpointFallbackRevision: number | null) =>
      db
        .update(sessions)
        .set({ checkpointRevision: 1, checkpointFallbackRevision })
        .where(eq(sessions.id, sessionId));
    const pins = createPostgresRepositoryPins(db);
    // Another session's, which needs the repository all along.
    const other = await checkpointed();
    expect(await pins.neededByCheckpoint(other)).toEqual(new Set(["docs"]));

    await pointAt(null);
    expect(await pins.neededByCheckpoint(sessionId)).toEqual(new Set());
    await pointAt(0);
    expect(await pins.neededByCheckpoint(sessionId)).toEqual(new Set(["docs"]));
  });

  test("a worker that cannot fetch a remote base is not handed the workspace a restarted context keeps", async () => {
    verdictBase = randomBytes(20).toString("hex");
    const sessionId = await checkpointed();
    await db
      .update(sessions)
      .set({ contextRestartRequestedAt: new Date() })
      .where(eq(sessions.id, sessionId));
    const [marked] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    if (!marked) throw new Error("session vanished");
    await db.transaction((tx) => applyContextRestart(tx, marked, new Date()));
    const claim = await launched(sessionId);

    await expect(claim({ workspace_restore: true })).rejects.toThrow(
      "does not fetch a remote base yet",
    );
    const next = await launched(sessionId, relaunchSession(db, sessionId));
    expect(
      await next({ workspace_restore: true, remote_base_restore: true }),
    ).toMatchObject({ restore: null, workspace_restore: { revision: 0 } });
  });

  test("a worker that cannot fetch a remote base still gets a session whose checkpoint needs none", async () => {
    const sessionId = await checkpointed();

    const claim = await launched(sessionId);

    expect(await claim()).toMatchObject({
      restore: { revision: 0 },
    });
  });
});
