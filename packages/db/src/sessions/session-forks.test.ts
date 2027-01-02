import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PGlite } from "@electric-sql/pglite";
import {
  MAX_RESTORE_CONFIGS,
  type RuntimeConfig,
  type SessionExtension,
} from "@werft-ai/contracts";
import {
  type AcceptSessionInput,
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  FORK_REVISION,
  type ForkedCheckpoint,
  forkSessionId,
  type SessionCatalog,
  type SessionViewer,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../checkpoints/checkpoint-store.ts";
import {
  createPostgresSessionReader,
  createPostgresSessionUnitOfWork,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  channelContexts,
  checkpointOutputExpiries,
  checkpointOutputs,
  checkpoints,
  conversations,
  deletedSources,
  memberships,
  sessionCleanups,
  sessionForks,
  sessionLinks,
  sessionShares,
  sessions,
  turns,
  users,
  workspaces,
} from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { person } from "../testing/people.ts";
import { markSession, SESSION_COLUMNS } from "../testing/session-marks.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, sessionClaim } from "../testing/sessions.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { withoutSurface } from "./input-participation.ts";
import {
  INCOMPATIBLE_CHECKPOINT_REASON,
  recordStartupFailure,
} from "./restore-failures.ts";
import { createPostgresSessionForks } from "./session-forks.ts";
import { FORKED_COLUMNS } from "./session-state.ts";

const OWNER = testCaller("00000000-0000-4000-8000-0000000000f1");
/** A caller of `owner`'s partition with the person `userId` behind it. */
function personOf(owner: typeof OWNER, userId: string) {
  return {
    ...owner,
    actor: {
      principal: { kind: "api_key" as const, id: owner.ownerId },
      userId,
      workspaceId: null,
      apiKeyId: null,
    },
  };
}
// Who asks for the forks here, and another person of the same owner.
const ASKER = personOf(OWNER, "00000000-0000-4000-8000-0000000000a1");
const OTHER = personOf(OWNER, "00000000-0000-4000-8000-0000000000a2");
const askerOf = (caller: typeof ASKER) => ({
  ownerId: caller.ownerId,
  userId: caller.actor.userId,
});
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
const digest = () => randomBytes(32).toString("hex");
const RUNTIME = {
  cliVersion: "2.1.270",
  engine: "claude",
  profileSha256: digest(),
  sdkVersion: "0.3.270",
};

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let source: string;
let fence: CheckpointFence;
let forks: ReturnType<typeof createPostgresSessionForks>;

/** A committed checkpoint of the source session, as a locked finalize leaves it. */
async function commitSource(revision: number, versionsHeld = true) {
  const checkpoint = {
    manifest_ref: `sessions/${source}/checkpoints/${String(revision).padStart(10, "0")}/attempt/publish/manifest.json`,
    manifest_sha256: digest(),
    manifest_version: `v${revision}`,
    revision,
  };
  expect(
    await commitCheckpoint(db, {
      checkpoint,
      fence,
      now: new Date(),
      runtime: RUNTIME,
      sessionId: source,
      turnId: null,
      versionsHeld,
    }),
  ).toEqual({ outcome: "committed", revision });
  return checkpoint;
}

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = testWorkerGateway(db, CATALOG);
  const worker = await claimedSession(db, gateway, OWNER);
  source = worker.sessionId;
  const { kind: _kind, ...held } = worker.principal as Extract<
    typeof worker.principal,
    { kind: "session" }
  >;
  fence = held;
  forks = createPostgresSessionForks(db);
  // A session records who started it.
  await db.insert(users).values(
    [ASKER, OTHER].map(({ actor: { userId } }) => ({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: userId,
    })),
  );
});

afterEach(async () => {
  await client.close();
});

function requested(
  requestKey: string,
  firstInput = "do it on v2 too",
  by = ASKER,
) {
  return forks.request({
    asker: askerOf(by),
    principal: by,
    firstInput,
    origin: { surface: "slack", note: "kept until the fork ends" },
    requestKey,
    sourceSessionId: source,
  });
}

async function forkRow(id: string) {
  const [row] = await db
    .select()
    .from(sessionForks)
    .where(eq(sessionForks.id, id));
  if (row === undefined) throw new Error(`no fork ${id}`);
  return row;
}

function copiedCheckpoint(forkId: string): ForkedCheckpoint {
  const key = `sessions/${forkId}/checkpoints/0000000001/fork/0000000000/attempt/publish/outputs/${digest()}`;
  return {
    generation: 2,
    manifestRef: `sessions/${forkId}/checkpoints/0000000001/fork/0000000000/attempt/publish/manifest.json`,
    manifestSha256: digest(),
    manifestVersion: "v-copy",
    model: TEST_MODEL,
    outputs: [{ bytes: 7, key, paths: ["out/a.md"] }],
    outputsDigest: digest(),
    takenOutputs: [{ path: "out/a.md", sha256: null }],
    runtime: RUNTIME,
    runtimeProfileScheme: 2,
    transcriptBytes: 1234,
  };
}

/** A fork of the source, asked for and copied. */
async function copiedFork(requestKey: string = randomUUID()) {
  await commitSource(0);
  const made = await requested(requestKey);
  if (made.outcome !== "requested") throw new Error(made.outcome);
  const checkpoint = copiedCheckpoint(made.fork.id);
  await forks.recordCopy(made.fork.id, { status: "copied", checkpoint });
  return { id: made.fork.id, checkpoint };
}

async function openInput(
  forkId: string,
  linkId?: string,
  principal: AcceptSessionInput["principal"] = ASKER,
): Promise<AcceptSessionInput> {
  return {
    limits: { storageLimitBytes: 1e15 },
    principal,
    idempotencyKey: forkId,
    payloadHash: forkId,
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    repository: "none",
    message: "do it on v2 too",
    fork: { id: forkId, ...(linkId === undefined ? {} : { linkId }) },
  };
}

// Every token of a config under one value: only the claims' tokens differ.
const tokenless = (config: RuntimeConfig): RuntimeConfig => ({
  ...config,
  provider: {
    ...config.provider,
    auth: { kind: "egress_token", token: "any" },
  },
  ...(config.mcp_servers === undefined
    ? {}
    : {
        mcp_servers: config.mcp_servers.map((server) => ({
          ...server,
          access: { kind: "egress_token" as const, token: "any" },
        })),
      }),
});

async function sessionCount(): Promise<number> {
  return (await db.select({ id: sessions.id }).from(sessions)).length;
}

describe("asking for a fork", () => {
  test("pins the source pointer under the id the asker and the key derive", async () => {
    await commitSource(0);
    const pointer = await commitSource(1);

    const made = await requested("slack-cmd:T1:C1:100.1");

    expect(made.outcome).toBe("requested");
    const id = forkSessionId(askerOf(ASKER), "slack-cmd:T1:C1:100.1");
    expect(await forkRow(id)).toMatchObject({
      status: "requested",
      ownerId: OWNER.ownerId,
      requestedBy: ASKER.actor.userId,
      sourceSessionId: source,
      sourceRevision: 1,
      sourceManifestRef: pointer.manifest_ref,
      sourceManifestSha256: pointer.manifest_sha256,
      sourceManifestVersion: pointer.manifest_version,
      firstInput: "do it on v2 too",
      copied: null,
    });
  });

  test("twice with the same key is one fork, whatever the second says", async () => {
    await commitSource(0);
    const first = await requested("same-key");
    const second = await requested("same-key", "another input");

    expect(first.outcome).toBe("requested");
    expect(second).toMatchObject({
      outcome: "existing",
      fork: { firstInput: "do it on v2 too" },
    });
    expect(await db.select().from(sessionForks)).toHaveLength(1);
  });

  test("the same key from another person is a fork of their own, and neither reads the other's", async () => {
    await commitSource(0);
    const mine = await requested("same-key");
    const theirs = await requested("same-key", "another input", OTHER);
    if (mine.outcome !== "requested") throw new Error(mine.outcome);

    // Not `existing`: that would hand them the first person's fork.
    expect(theirs).toMatchObject({
      outcome: "requested",
      fork: { firstInput: "another input" },
    });
    if (theirs.outcome !== "requested") throw new Error(theirs.outcome);
    expect(theirs.fork.id).not.toBe(mine.fork.id);
    expect(
      (await db.select().from(sessionForks)).map((row) => row.requestedBy),
    ).toEqual(expect.arrayContaining([ASKER.actor.userId, OTHER.actor.userId]));
    expect(await forks.find(askerOf(OTHER), mine.fork.id)).toBeNull();
    expect(await forks.find(askerOf(ASKER), theirs.fork.id)).toBeNull();
    expect((await forks.find(askerOf(ASKER), mine.fork.id))?.id).toBe(
      mine.fork.id,
    );
  });

  test("is refused for another owner's session and for a session with nothing held to copy", async () => {
    expect(await requested("no-checkpoint")).toEqual({
      outcome: "no_checkpoint",
    });
    await commitSource(0, false);
    expect(await requested("not-held")).toEqual({ outcome: "no_checkpoint" });
    await commitSource(1);
    expect(
      await forks.request({
        asker: { ...askerOf(ASKER), ownerId: randomUUID() },
        principal: ASKER,
        firstInput: "x",
        requestKey: "other-owner",
        sourceSessionId: source,
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await db.select().from(sessionForks)).toHaveLength(0);
  });

  test("[보안] a session an owner hid is forked no more, and another's hiding changes nothing", async () => {
    await commitSource(0);
    const hide = (sessionId: string) =>
      db.transaction(async (tx) => {
        // The hiding it belongs to is not what the request reads.
        await tx.execute(sql`SET LOCAL session_replication_role = replica`);
        await tx.execute(sql`
          INSERT INTO hidden_sessions (hidden_id, session_id, relation)
          VALUES (gen_random_uuid(), ${sessionId}::uuid, 'own')`);
      });
    await hide(randomUUID());
    expect((await requested("shown")).outcome).toBe("requested");
    await hide(source);
    expect(await requested("hidden")).toEqual({ outcome: "not_found" });
    expect(await db.select().from(sessionForks)).toHaveLength(1);
  });
});

describe("the copy pass's side", () => {
  test("takes the fork with what the source checkpoint's row records, and leaves it copying when out of time", async () => {
    const pointer = await commitSource(0);
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);

    const next = await forks.nextToCopy();

    expect(next).toEqual({
      id: made.fork.id,
      source: {
        manifestRef: pointer.manifest_ref,
        manifestSha256: pointer.manifest_sha256,
        manifestVersion: pointer.manifest_version,
        model: TEST_MODEL,
        revision: 0,
        runtimeProfileScheme: null,
        sessionId: source,
      },
    });
    await forks.recordCopy(made.fork.id, { status: "pending" });
    expect((await forkRow(made.fork.id)).status).toBe("copying");
    expect((await forks.nextToCopy())?.id).toBe(made.fork.id);
  });

  test("a fork that failed keeps neither its first input nor its origin, and is not copied again", async () => {
    await commitSource(0);
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);

    await forks.recordCopy(made.fork.id, {
      status: "failed",
      reason: "source_missing",
      detail: "gone",
    });

    const row = await forkRow(made.fork.id);
    expect(row).toMatchObject({
      status: "failed",
      failureReason: "source_missing",
      firstInput: null,
      origin: null,
      copied: null,
    });
    expect(row.settledAt).not.toBeNull();
    expect(await forks.nextToCopy()).toBeNull();
    // A late pass that finished its copy does not bring it back.
    await forks.recordCopy(made.fork.id, {
      status: "copied",
      checkpoint: copiedCheckpoint(made.fork.id),
    });
    expect((await forkRow(made.fork.id)).status).toBe("failed");
  });

  test("the fork tried longest ago comes first", async () => {
    await commitSource(0);
    const first = await requested("first");
    const second = await requested("second");
    if (first.outcome !== "requested" || second.outcome !== "requested") {
      throw new Error("not requested");
    }
    expect((await forks.nextToCopy())?.id).toBe(first.fork.id);

    await forks.recordCopy(first.fork.id, { status: "pending" });

    expect((await forks.nextToCopy())?.id).toBe(second.fork.id);
  });
});

describe("checkpoint collection and a fork", () => {
  test("the source revision stays pinned while the copy is waited on, and no longer once it ended", async () => {
    await commitSource(0);
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);
    const collection = createPostgresCheckpointStore(db);

    expect(await collection.readForkPinnedRevisions(source)).toEqual([0]);
    await forks.recordCopy(made.fork.id, { status: "pending" });
    expect(await collection.readForkPinnedRevisions(source)).toEqual([0]);

    await forks.recordCopy(made.fork.id, {
      status: "copied",
      checkpoint: copiedCheckpoint(made.fork.id),
    });

    expect(await collection.readForkPinnedRevisions(source)).toEqual([]);
  });

  test("a failed fork is listed for cleaning until it is marked cleaned", async () => {
    await commitSource(0);
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);
    expect(await forks.failedUncleaned(10)).toEqual([]);
    await forks.recordCopy(made.fork.id, {
      status: "failed",
      reason: "source_damaged",
      detail: "x",
    });

    expect(await forks.failedUncleaned(10)).toEqual([made.fork.id]);
    await forks.markCleaned(made.fork.id);

    expect(await forks.failedUncleaned(10)).toEqual([]);
    expect((await forkRow(made.fork.id)).cleanedAt).not.toBeNull();
  });
});

describe("opening a fork's session", () => {
  test("a fork not copied opens nothing: no session, no turn, and the fork stays", async () => {
    await commitSource(0);
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);
    const before = await sessionCount();
    const accept = createPostgresSessionUnitOfWork(db);

    expect(
      await accept.acceptInputAtomic(await openInput(made.fork.id)),
    ).toEqual({ outcome: "fork_not_copied", status: "requested" });
    await forks.recordCopy(made.fork.id, { status: "pending" });
    expect(
      await accept.acceptInputAtomic(await openInput(made.fork.id)),
    ).toEqual({ outcome: "fork_not_copied", status: "copying" });
    await forks.recordCopy(made.fork.id, {
      status: "failed",
      reason: "source_missing",
      detail: "gone",
    });
    expect(
      await accept.acceptInputAtomic(await openInput(made.fork.id)),
    ).toEqual({ outcome: "fork_not_copied", status: "failed" });
    expect(
      await accept.acceptInputAtomic(await openInput(randomUUID())),
    ).toEqual({ outcome: "fork_not_copied", status: null });

    expect(await sessionCount()).toBe(before);
    expect(
      await db.select().from(sessions).where(eq(sessions.id, made.fork.id)),
    ).toEqual([]);
  });

  test("[보안] a fork of one that stays its person's does not open for others", async () => {
    const fork = await copiedFork();
    await db
      .update(sessions)
      .set({ staysPrivate: true })
      .where(eq(sessions.id, source));
    expect(
      await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
        await openInput(fork.id),
      ),
    ).toEqual({ outcome: "fork_not_copied", status: null });
  });

  test("a copied fork opens the session under the fork's id, with the copied checkpoint as its pointer and its first input queued", async () => {
    const requestKey = randomUUID();
    const fork = await copiedFork(requestKey);

    const opened = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id),
    );

    expect(opened).toMatchObject({
      outcome: "accepted",
      response: { session_id: forkSessionId(askerOf(ASKER), requestKey) },
    });
    const [session] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, fork.id));
    const [origin] = await db
      .select()
      .from(sessions)
      .where(eq(sessions.id, source));
    expect(session).toMatchObject({
      forkedFromSessionId: source,
      forkedFromRevision: 0,
      checkpointRevision: FORK_REVISION,
      executionGeneration: fork.checkpoint.generation,
      runtimeEngine: RUNTIME.engine,
      runtimeProfileSha256: RUNTIME.profileSha256,
      // The source's, whatever the opening request named.
      repositoryMode: origin?.repositoryMode,
      repositoryId: origin?.repositoryId,
      repoUrl: origin?.repoUrl,
    });
    expect(session?.legacyRuntimeConfigs).not.toBeNull();
    expect(
      await db
        .select()
        .from(checkpoints)
        .where(eq(checkpoints.sessionId, fork.id)),
    ).toMatchObject([
      {
        revision: FORK_REVISION,
        manifestRef: fork.checkpoint.manifestRef,
        manifestSha256: fork.checkpoint.manifestSha256,
        manifestVersion: fork.checkpoint.manifestVersion,
        versionsHeld: true,
        parentRevision: CHECKPOINT_ROOT_PARENT,
        model: TEST_MODEL,
        runtimeEngine: RUNTIME.engine,
        runtimeProfileScheme: 2,
        transcriptBytes: 1234,
        outputsRecorded: true,
        outputsDigest: fork.checkpoint.outputsDigest,
        changedOutputs: [{ path: "out/a.md", sha256: null }],
        collectedAt: null,
      },
    ]);
    expect(
      await db
        .select({
          key: checkpointOutputs.objectKey,
          bytes: checkpointOutputs.bytes,
        })
        .from(checkpointOutputs)
        .where(eq(checkpointOutputs.sessionId, fork.id)),
    ).toEqual(
      fork.checkpoint.outputs.map(({ key, bytes }) => ({ key, bytes })),
    );
    expect(
      await db
        .select({ sequence: turns.sequence, status: turns.status })
        .from(turns)
        .where(eq(turns.sessionId, fork.id)),
    ).toEqual([{ sequence: 1, status: "queued" }]);
    const row = await forkRow(fork.id);
    expect(row).toMatchObject({
      status: "opened",
      firstInput: null,
      origin: null,
    });
    // A purge of the session leaves this row: it keeps no file name.
    expect(JSON.stringify(row)).not.toContain("out/a.md");
    expect(row.settledAt).not.toBeNull();
    // The source is read, never written.
    expect(origin?.checkpointRevision).toBe(0);
    expect(origin?.forkedFromSessionId).toBeNull();
  });

  test("a fork's outputs are counted from when it opens, by its workspace's period", async () => {
    const fork = await copiedFork();
    const workspaceId = randomUUID();
    await db.insert(workspaces).values({
      id: workspaceId,
      slug: "w",
      name: "w",
      settings: { output_retention_days: 7 },
    });
    await db
      .insert(memberships)
      .values({ workspaceId, userId: ASKER.actor.userId, role: "owner" });
    const opened = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
      ...(await openInput(fork.id, undefined, {
        ...ASKER,
        actor: { ...ASKER.actor, workspaceId },
      })),
      agentReleaseId: await fixtureRelease(db, workspaceId),
    });
    expect(opened.outcome).toBe("accepted");

    const ends = await db
      .select({
        key: checkpointOutputExpiries.objectKey,
        days: sql<number>`round(extract(epoch FROM ${checkpointOutputExpiries.expiresAt} - now()) / 86400)::int`,
      })
      .from(checkpointOutputExpiries)
      .where(eq(checkpointOutputExpiries.sessionId, fork.id));
    expect(ends).toEqual([
      { key: fork.checkpoint.outputs[0]?.key ?? "", days: 7 },
    ]);
  });

  test("a fork keeps its source's remote base commit", async () => {
    const fork = await copiedFork();
    const remoteBase = randomBytes(20).toString("hex");
    await db
      .update(checkpoints)
      .set({ remoteBaseCommit: remoteBase, remoteBaseAttached: ["docs"] })
      .where(
        and(eq(checkpoints.sessionId, source), eq(checkpoints.revision, 0)),
      );

    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id),
    );

    const [copied] = await db
      .select({
        commit: checkpoints.remoteBaseCommit,
        attached: checkpoints.remoteBaseAttached,
      })
      .from(checkpoints)
      .where(eq(checkpoints.sessionId, fork.id));
    expect(copied).toEqual({ commit: remoteBase, attached: ["docs"] });
  });

  test("[보안] a fork of a session no guest may see is none either, told of the same channels and of what a search found", async () => {
    const foundBySearch = {
      history: [],
      search: [{ id: "C0READ", name: "read" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    await db
      .update(sessions)
      .set({ closedToGuests: true, toldChannelIds: ["C0READ"], foundBySearch })
      .where(eq(sessions.id, source));
    const fork = await copiedFork();
    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id),
    );
    const [opened] = await db
      .select({
        closedToGuests: sessions.closedToGuests,
        toldChannelIds: sessions.toldChannelIds,
        foundBySearch: sessions.foundBySearch,
      })
      .from(sessions)
      .where(eq(sessions.id, fork.id));
    expect(opened).toEqual({
      closedToGuests: true,
      toldChannelIds: ["C0READ"],
      foundBySearch,
    });
  });

  test("has of its source's row what the definition says a fork copies, and nothing else", async () => {
    const fork = await copiedFork();
    // Whom the source is of and by is judged before it is opened, and the
    // configs it ran under are gathered from what it holds.
    const read = ["id", "ownerId", "workspaceId", "agentReleaseId"];
    await markSession(
      db,
      source,
      SESSION_COLUMNS.filter(
        (name) =>
          ![...read, "legacyRuntimeConfigs", "staysPrivate"].includes(name),
      ),
    );
    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id),
    );
    const rowOf = async (id: string) =>
      (await db.select().from(sessions).where(eq(sessions.id, id)))[0] as
        | Record<string, unknown>
        | undefined;
    const [from, opened] = [await rowOf(source), await rowOf(fork.id)];
    if (from === undefined || opened === undefined) throw new Error("no row");
    const taken = SESSION_COLUMNS.filter(
      (name) =>
        !read.includes(name) &&
        from[name] !== null &&
        isDeepStrictEqual(opened[name], from[name]),
    );
    expect(taken.sort()).toEqual([...FORKED_COLUMNS].sort());
    for (const name of FORKED_COLUMNS) delete opened[name];
    expect(JSON.stringify(opened)).not.toMatch(/marked-|7a7a7a7a-/);
  });

  test("opened twice is one session", async () => {
    const fork = await copiedFork();
    const accept = createPostgresSessionUnitOfWork(db);
    const before = await sessionCount();

    const first = await accept.acceptInputAtomic(await openInput(fork.id));
    const second = await accept.acceptInputAtomic(await openInput(fork.id));

    expect(first.outcome).toBe("accepted");
    expect(second).toMatchObject({
      outcome: "replayed",
      response: { session_id: fork.id },
    });
    expect(await sessionCount()).toBe(before + 1);
  });

  test("its first launch takes a generation past every copied transcript part's, and its worker is handed the copied checkpoint", async () => {
    const fork = await copiedFork();
    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id),
    );

    const launch = await launchSession(db, { sessionId: fork.id });

    expect(launch.generation).toBe(fork.checkpoint.generation + 1);
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    expect(claimed).toMatchObject({
      session_id: fork.id,
      restore: {
        revision: FORK_REVISION,
        manifest_ref: fork.checkpoint.manifestRef,
        manifest_sha256: fork.checkpoint.manifestSha256,
        manifest_version: fork.checkpoint.manifestVersion,
      },
    });
  });

  test("opened on another release than its source ran, the session runs that release, and its worker is offered first the config the copied checkpoint was made under", async () => {
    // A source whose claim says the config its checkpoint was made under.
    const ran = await sessionClaim(db, gateway, OWNER);
    source = ran.sessionId;
    const { kind: _kind, ...held } = ran.principal as Extract<
      typeof ran.principal,
      { kind: "session" }
    >;
    fence = held;
    const fork = await copiedFork();
    // What the agent's active release is by the time the fork is opened.
    const active = await makeFixtureRelease(db, { spec: { tools: ["Read"] } });

    await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
      ...(await openInput(fork.id)),
      agentReleaseId: active,
    });

    const [row] = await db
      .select({ agentReleaseId: sessions.agentReleaseId })
      .from(sessions)
      .where(eq(sessions.id, fork.id));
    expect(row?.agentReleaseId).toBe(active);
    const launch = await launchSession(db, { sessionId: fork.id });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    expect(claimed.runtime_config.tools).toEqual(["Read"]);
    expect(ran.claimed.runtime_config.tools).not.toEqual(["Read"]);
    expect(claimed.restore).toMatchObject({
      revision: FORK_REVISION,
      manifest_ref: fork.checkpoint.manifestRef,
    });
    // The source's config, with this claim's own provider token.
    expect(claimed.restore_runtime_configs?.[0]).toEqual({
      ...ran.claimed.runtime_config,
      provider: {
        ...ran.claimed.runtime_config.provider,
        auth: claimed.runtime_config.provider.auth,
      },
    });
  });

  test("it keeps the MCP servers and platform prompt a session started now gets, and none of its source's", async () => {
    const fork = await copiedFork();
    const stale = {
      mcpStart: { servers: ["only-on-the-source"] },
      platformPrompt: { text: "only on the source" },
      workspaceMcpStart: { servers: ["only-on-the-source"] },
    };
    await db
      .update(sessions)
      .set(stale as never)
      .where(eq(sessions.id, source));
    const accept = createPostgresSessionUnitOfWork(db);
    const startSnapshots = async (id: string) => {
      const [row] = await db
        .select({
          mcpStart: sessions.mcpStart,
          platformPrompt: sessions.platformPrompt,
          workspaceMcpStart: sessions.workspaceMcpStart,
        })
        .from(sessions)
        .where(eq(sessions.id, id));
      return row;
    };

    await accept.acceptInputAtomic(await openInput(fork.id));
    const { fork: _fork, ...plain } = await openInput(fork.id);
    const started = await accept.acceptInputAtomic({
      ...plain,
      idempotencyKey: randomUUID(),
    });
    if (started.outcome !== "accepted") throw new Error(started.outcome);

    expect(await startSnapshots(fork.id)).toEqual(
      await startSnapshots(started.response.session_id),
    );
    expect(await startSnapshots(fork.id)).not.toEqual(stale as never);
    // The source is read, never written.
    expect(await startSnapshots(source)).toEqual(stale as never);
  });

  test("opened after its agent's MCP servers changed, the session runs the servers a session started now gets, and its worker is offered the config the copied checkpoint was made under, with the server its source ran with", async () => {
    // A source of a workspace, whose claim ran a workspace server.
    const workspaceId = randomUUID();
    const agentReleaseId = await makeFixtureRelease(db, { workspaceId });
    const by = await person(db, workspaceId, "owner");
    const start = {
      limits: { storageLimitBytes: 1e15 },
      principal: by,
      agentReleaseId,
      model: TEST_MODEL,
      repository: "none" as const,
      message: "do it on v2 too",
    };
    // A server of the workspace, which the source takes as it starts and at
    // its claim's turn boundary.
    const wikiId = randomUUID();
    await db.insert(schema.workspaceMcpServers).values({
      id: wikiId,
      workspaceId,
      name: "wiki",
      url: "https://wiki.example.invalid/mcp",
      authKind: "none",
      toolDefault: "allow_all",
      tools: [{ name: "read", description: null }],
    });
    await db.insert(schema.workspaceMcpConnections).values({
      serverId: wikiId,
      subject: "workspace",
      state: "active",
      connectedAt: new Date(),
    });
    const accept = createPostgresSessionUnitOfWork(db);
    const first = await accept.acceptInputAtomic({
      ...start,
      idempotencyKey: randomUUID(),
      payloadHash: randomUUID(),
    });
    if (first.outcome !== "accepted") throw new Error(first.outcome);
    source = first.response.session_id;
    const claim = async (sessionId: string) => {
      const launch = await launchSession(db, { sessionId });
      const claimed = await gateway.bootstrapClaim(
        { kind: "bootstrap" },
        {
          execution_id: launch.executionId,
          execution_generation: launch.generation,
          credential: { kind: "launch_nonce", nonce: launch.nonce },
          capabilities: { workspace_mcp: true },
        },
      );
      return { claimed, worker: workerOf(claimed, launch.executionId) };
    };
    const ran = await claim(source);
    await db
      .update(schema.workspaceMcpServers)
      .set({ deletedAt: new Date(), deletedBy: by.actor?.userId as string })
      .where(eq(schema.workspaceMcpServers.id, wikiId));
    const { kind: _kind, ...held } = ran.worker.principal as Extract<
      typeof ran.worker.principal,
      { kind: "session" }
    >;
    fence = held;
    await commitSource(0);
    const made = await forks.request({
      asker: { ownerId: by.ownerId, userId: by.actor?.userId as string },
      principal: by,
      firstInput: start.message,
      requestKey: randomUUID(),
      sourceSessionId: source,
    });
    if (made.outcome !== "requested") throw new Error(made.outcome);
    const checkpoint = copiedCheckpoint(made.fork.id);
    await forks.recordCopy(made.fork.id, { status: "copied", checkpoint });

    // By now the workspace has no server on: a session started now runs none.
    expect(
      await accept.acceptInputAtomic({
        ...start,
        idempotencyKey: made.fork.id,
        payloadHash: made.fork.id,
        fork: { id: made.fork.id },
      }),
    ).toMatchObject({ outcome: "accepted" });
    const { claimed } = await claim(made.fork.id);

    const serversOf = (config: RuntimeConfig) =>
      (config.mcp_servers ?? []).map(({ name }) => name);
    const madeUnder = ran.claimed.runtime_config;
    expect(serversOf(madeUnder)).toEqual(["wiki"]);
    expect(madeUnder.tools).toContain("mcp__wiki__read");
    expect(serversOf(claimed.runtime_config)).toEqual([]);
    expect(claimed.runtime_config.tools).not.toContain("mcp__wiki__read");
    expect(claimed.restore).toMatchObject({
      revision: FORK_REVISION,
      manifest_ref: checkpoint.manifestRef,
    });
    expect(
      (claimed.restore_runtime_configs ?? []).map(tokenless),
    ).toContainEqual(tokenless(madeUnder));
    // What else a checkpoint's fingerprint reads of a claim.
    expect(claimed.principal.owner_scope).toEqual(
      ran.claimed.principal.owner_scope,
    );
    expect(claimed.workspace.repository).toEqual(
      ran.claimed.workspace.repository,
    );
  });

  test("opened by anyone but the person who asked, a copied fork is not there: no session, and the fork stays copied for its asker", async () => {
    const fork = await copiedFork();
    const before = await sessionCount();
    const accept = createPostgresSessionUnitOfWork(db);
    const elsewhere = personOf(testCaller(randomUUID()), ASKER.actor.userId);

    // Another person of the owner, the same person in another owner's
    // partition, and the owner's key with no person behind it.
    for (const who of [OTHER, elsewhere, OWNER]) {
      expect(
        await accept.acceptInputAtomic(
          await openInput(fork.id, undefined, who),
        ),
      ).toEqual({ outcome: "fork_not_copied", status: null });
    }
    for (const who of [OTHER, elsewhere]) {
      expect(await forks.find(askerOf(who), fork.id)).toBeNull();
      await forks.refuseOpen(askerOf(who), fork.id, "open_refused");
    }

    expect(await sessionCount()).toBe(before);
    expect(await forkRow(fork.id)).toMatchObject({
      status: "copied",
      failureReason: null,
      firstInput: "do it on v2 too",
      requestedBy: ASKER.actor.userId,
    });
    expect(
      await accept.acceptInputAtomic(await openInput(fork.id)),
    ).toMatchObject({ outcome: "accepted" });
  });

  test("a fork that may not be opened is failed by its asker, and an opened one is left as it is", async () => {
    const refused = await copiedFork("refused");
    await forks.refuseOpen(askerOf(ASKER), refused.id, "open_refused");
    expect(await forkRow(refused.id)).toMatchObject({
      status: "failed",
      failureReason: "open_refused",
      firstInput: null,
      origin: null,
    });
    expect(await forks.failedUncleaned(10)).toEqual([refused.id]);

    const made = await requested("opened");
    if (made.outcome !== "requested") throw new Error(made.outcome);
    await forks.recordCopy(made.fork.id, {
      status: "copied",
      checkpoint: copiedCheckpoint(made.fork.id),
    });
    await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(made.fork.id),
    );
    await forks.refuseOpen(askerOf(ASKER), made.fork.id, "open_refused");

    expect((await forkRow(made.fork.id)).status).toBe("opened");
    expect(await forks.failedUncleaned(10)).toEqual([refused.id]);
  });
});

describe("opening a fork after its agent's extensions changed", () => {
  const pin = (name: string): SessionExtension => ({
    bundle_id: randomUUID(),
    name,
    digest: digest(),
    scope: "agent",
  });
  const claimedOf = ({ name, digest, scope }: SessionExtension) => ({
    name,
    digest,
    scope,
  });

  /**
   * A source claimed with `extensions`, which keeps the configs `earlier`
   * makes of the one it ran; a copied fork of it, opened into a session
   * that starts with `now`; and that session's first claim.
   */
  async function forkAcross(
    extensions: SessionExtension[] | null,
    now: SessionExtension[] | undefined,
    earlier: (ran: RuntimeConfig) => RuntimeConfig[] = () => [],
  ) {
    const ran = await sessionClaim(db, gateway, OWNER, {
      before: (id) =>
        db.update(sessions).set({ extensions }).where(eq(sessions.id, id)),
    });
    source = ran.sessionId;
    const { kind: _kind, ...held } = ran.principal as Extract<
      typeof ran.principal,
      { kind: "session" }
    >;
    fence = held;
    const madeUnder = ran.claimed.runtime_config;
    await db
      .update(sessions)
      .set({ legacyRuntimeConfigs: earlier(madeUnder) })
      .where(eq(sessions.id, source));
    const fork = await copiedFork();
    expect(
      await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
        ...(await openInput(fork.id)),
        ...(now === undefined ? {} : { extensions: now }),
      }),
    ).toMatchObject({ outcome: "accepted" });
    const launch = await launchSession(db, { sessionId: fork.id });
    const claimed = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    expect(claimed.restore).toMatchObject({
      revision: FORK_REVISION,
      manifest_ref: fork.checkpoint.manifestRef,
    });
    return { claimed, forkId: fork.id, madeUnder };
  }

  test("opened into a session that starts with other extensions than its source ran with, the session runs its own, and its worker is offered the config the copied checkpoint was made under, with the extensions its source ran with", async () => {
    const review = pin("review");
    // The same name under another digest, another name, and none.
    for (const now of [
      [{ ...pin("review"), digest: digest() }],
      [pin("lint")],
      [],
      undefined,
    ]) {
      const { claimed, madeUnder } = await forkAcross([review], now);

      expect(madeUnder.extensions).toEqual([claimedOf(review)]);
      expect(claimed.runtime_config.extensions).toEqual(
        now === undefined || now.length === 0 ? undefined : now.map(claimedOf),
      );
      expect(
        (claimed.restore_runtime_configs ?? []).map(tokenless),
      ).toContainEqual(tokenless(madeUnder));
    }
  });

  test("from a source that ran with none, whether its row holds none or nothing, its worker is offered the config the copied checkpoint was made under, with none", async () => {
    for (const extensions of [null, []]) {
      const { claimed, madeUnder } = await forkAcross(extensions, [
        pin("review"),
      ]);

      expect(madeUnder.extensions).toBeUndefined();
      expect(
        (claimed.restore_runtime_configs ?? []).map(tokenless),
      ).toContainEqual(tokenless(madeUnder));
    }
  });

  test("from a source that ran with none and kept as many earlier configs as a claim offers, the config the copied checkpoint was made under is offered to none of its workers: the restore is refused, and the session stops for an operator instead of resuming under another config", async () => {
    // Each kept config ran another model: none of them is the checkpoint's.
    const { claimed, forkId, madeUnder } = await forkAcross(
      null,
      [pin("review")],
      (ran) =>
        Array.from({ length: MAX_RESTORE_CONFIGS - 1 }, (_, at) => ({
          ...ran,
          model: `earlier-model-${at}`,
        })),
    );

    const offered = (claimed.restore_runtime_configs ?? []).map(tokenless);
    expect(offered).toHaveLength(MAX_RESTORE_CONFIGS);
    expect(offered).not.toContainEqual(tokenless(madeUnder));
    // What its worker ends the attempt with when no offered config matches.
    await db
      .update(attempts)
      .set({
        endReason:
          "Checkpoint restore refused (INCOMPATIBLE_CHECKPOINT): profile where this worker runs another",
      })
      .where(eq(attempts.id, claimed.attempt_id));
    const opened = async () => {
      const [row] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.id, forkId));
      if (row === undefined) throw new Error("no fork session");
      return row;
    };
    const session = await opened();
    expect(
      await db.transaction((tx) =>
        recordStartupFailure(tx as unknown as Database, {
          session,
          attemptId: claimed.attempt_id,
          now: new Date(),
        }),
      ),
    ).toBe("recovery_required");
    expect(await opened()).toMatchObject({
      status: "failed",
      admissionState: "recovery_required",
      restoreFailureReason: INCOMPATIBLE_CHECKPOINT_REASON,
      restoreRetryAt: null,
    });
  });
});

describe("opening a fork's session for a reserved thread link", () => {
  /** A link reserved for a new thread of the source's channel, with no session yet. */
  async function reservedLink(): Promise<string> {
    const thread = await fixtureSessionThread(db, source);
    const [held] = await db
      .select()
      .from(sessionLinks)
      .where(eq(sessionLinks.id, thread.linkId));
    if (held === undefined) throw new Error("no link");
    const linkId = randomUUID();
    await db.insert(sessionLinks).values({
      ...held,
      id: linkId,
      sessionId: null,
      surfaceRef: "slack:T1:C1:200.1",
      threadId: "200.1",
      openedByTs: "200.1",
    });
    return linkId;
  }

  test("the link holds the session once the acceptance commits", async () => {
    const fork = await copiedFork();
    const linkId = await reservedLink();

    const opened = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(fork.id, linkId),
    );

    expect(opened.outcome).toBe("accepted");
    expect(
      await db
        .select({ sessionId: sessionLinks.sessionId })
        .from(sessionLinks)
        .where(eq(sessionLinks.id, linkId)),
    ).toEqual([{ sessionId: fork.id }]);
  });

  test("a link that holds another session commits nothing: no session, and the fork stays copied", async () => {
    const fork = await copiedFork();
    const thread = await fixtureSessionThread(db, source);
    const before = await sessionCount();

    await expect(
      createPostgresSessionUnitOfWork(db).acceptInputAtomic(
        await openInput(fork.id, thread.linkId),
      ),
    ).rejects.toThrow("already holds another session");

    expect(await sessionCount()).toBe(before);
    expect((await forkRow(fork.id)).status).toBe("copied");
    expect(
      await db
        .select()
        .from(checkpoints)
        .where(eq(checkpoints.sessionId, fork.id)),
    ).toEqual([]);
  });

  test("with no surface taking part, a link is refused and nothing is committed", async () => {
    const fork = await copiedFork();
    const before = await sessionCount();

    await expect(
      createSessionUnitOfWorkWithoutSurface(
        db,
        withoutSurface,
      ).acceptInputAtomic(await openInput(fork.id, randomUUID())),
    ).rejects.toThrow("needs that surface's part");

    expect(await sessionCount()).toBe(before);
    expect((await forkRow(fork.id)).status).toBe("copied");
  });
});

describe("a session detail's forks", () => {
  const viewerOf = (caller: typeof ASKER): SessionViewer => ({
    userId: caller.actor.userId,
    apiKeyId: null,
    agentIds: [],
  });

  beforeEach(async () => {
    await commitSource(0);
  });

  /** A fork of the source, asked for by ASKER, copied and opened. */
  async function openedFork(): Promise<string> {
    const made = await requested(randomUUID());
    if (made.outcome !== "requested") throw new Error(made.outcome);
    await forks.recordCopy(made.fork.id, {
      status: "copied",
      checkpoint: copiedCheckpoint(made.fork.id),
    });
    const opened = await createPostgresSessionUnitOfWork(db).acceptInputAtomic(
      await openInput(made.fork.id),
    );
    expect(opened.outcome).toBe("accepted");
    return made.fork.id;
  }

  async function linksOf(sessionId: string, viewer?: SessionViewer) {
    const detail = await createPostgresSessionReader(db).getSession(
      OWNER.ownerId,
      sessionId,
      viewer,
    );
    return { forked_from: detail?.forked_from, forks: detail?.forks };
  }

  async function rowOf(id: string) {
    const [row] = await db
      .select({ title: sessions.title, createdAt: sessions.createdAt })
      .from(sessions)
      .where(eq(sessions.id, id));
    if (row === undefined) throw new Error(`no session ${id}`);
    return { title: row.title, created_at: row.createdAt.toISOString() };
  }

  /** Moves the session into a workspace of its own and shares it as `scope`. */
  async function sharedAs(
    sessionId: string,
    scope: "private" | "private_channel",
  ) {
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, sessionId));
    await db
      .insert(sessionShares)
      .values({ sessionId, ownerId: OWNER.ownerId, workspaceId, scope });
    return workspaceId;
  }

  test("lists the forks the viewer may read, newest first, and neither lists nor counts one they may not", async () => {
    const shared = await openedFork();
    const mine = await openedFork();
    await sharedAs(mine, "private");
    await db
      .update(sessions)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(sessions.id, shared));

    expect(await linksOf(source, viewerOf(OTHER))).toEqual({
      forked_from: null,
      forks: [
        {
          id: shared,
          title: null,
          status: "queued",
          state: "queued",
          created_at: (await rowOf(shared)).created_at,
          revision: 0,
        },
      ],
    });
    expect(
      (await linksOf(source, viewerOf(ASKER))).forks?.map((fork) => fork.id),
    ).toEqual([mine, shared]);
  });

  test("a fork reads the session it came from, and only its checkpoint once the viewer may not read that session", async () => {
    const fork = await openedFork();

    expect(await linksOf(fork, viewerOf(OTHER))).toEqual({
      forked_from: {
        session_id: source,
        title: (await rowOf(source)).title,
        revision: 0,
        readable: true,
      },
      forks: [],
    });
    // Its creator is no person: nobody reads it now.
    await sharedAs(source, "private");
    expect(await linksOf(fork, viewerOf(OTHER))).toEqual({
      forked_from: {
        session_id: null,
        title: null,
        revision: 0,
        readable: false,
      },
      forks: [],
    });
  });

  test("a fork in a private channel is listed only for a viewer the policy found a member of that channel", async () => {
    const fork = await openedFork();
    const workspaceId = await sharedAs(fork, "private_channel");
    const agentId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "channel-agent",
      name: "channel agent",
    });
    const channel = randomUUID();
    const place = { workspaceId, teamId: "T0FORK", channelId: "C0FORK" };
    await db.insert(channelContexts).values({ id: randomUUID(), ...place });
    await db
      .insert(conversations)
      .values({ id: channel, agentId, kind: "channel", ...place });
    await db
      .update(sessions)
      .set({ parentConversationId: channel })
      .where(eq(sessions.id, fork));

    expect((await linksOf(source, viewerOf(OTHER))).forks).toEqual([]);
    expect(
      (
        await linksOf(source, {
          ...viewerOf(OTHER),
          privateChannels: [channel],
        })
      ).forks?.map((row) => row.id),
    ).toEqual([fork]);
  });

  test("a fork the cleanup hid is not listed, and its source then reads as not readable", async () => {
    const fork = await openedFork();
    const now = new Date();
    await db.insert(sessionCleanups).values({
      sessionId: source,
      state: "deleted",
      noticeId: randomUUID(),
      periodDays: 30,
      lastUsedAt: now,
      notifiedAt: now,
      slackNotice: "sent",
      deletedAt: now,
      purgeAfter: now,
    });
    await db.insert(sessionCleanups).values({
      sessionId: fork,
      state: "deleted",
      noticeId: randomUUID(),
      periodDays: 30,
      lastUsedAt: now,
      notifiedAt: now,
      slackNotice: "sent",
      deletedAt: now,
      purgeAfter: now,
    });

    expect(await linksOf(source, viewerOf(ASKER))).toEqual({
      forked_from: null,
      forks: [],
    });
    expect((await linksOf(fork, viewerOf(ASKER))).forked_from).toEqual({
      session_id: null,
      title: null,
      revision: 0,
      readable: false,
    });
  });

  test("a title withheld for its deleted Slack message reads as none, both in the list and as the source", async () => {
    const fork = await openedFork();
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
    const place = { team_id: "T0FORK", channel_id: "C0TITLE", ts: "1.000200" };
    // In a workspace, as a Slack source is; ASKER started both, so reads both.
    for (const id of [source, fork]) {
      await db
        .update(sessions)
        .set({
          workspaceId,
          createdByUserId: ASKER.actor.userId,
          title: "asked in Slack",
          titleSource: "derived",
        })
        .where(eq(sessions.id, id));
      await db
        .update(turns)
        .set({ sources: { direct: [place], inherited: [] } as never })
        .where(and(eq(turns.sessionId, id), eq(turns.sequence, 1)));
    }
    // Shown before the deletion, so what follows is a withholding.
    expect(
      (await linksOf(source, viewerOf(ASKER))).forks?.map((row) => row.title),
    ).toEqual(["asked in Slack"]);
    expect((await linksOf(fork, viewerOf(ASKER))).forked_from).toEqual({
      session_id: source,
      title: "asked in Slack",
      revision: 0,
      readable: true,
    });

    await db.insert(deletedSources).values({
      workspaceId,
      teamId: place.team_id,
      channelId: place.channel_id,
      ts: place.ts,
      deletedAt: new Date(),
    });
    expect(
      (await linksOf(source, viewerOf(ASKER))).forks?.map((row) => [
        row.id,
        row.title,
      ]),
    ).toEqual([[fork, null]]);
    expect((await linksOf(fork, viewerOf(ASKER))).forked_from).toEqual({
      session_id: source,
      title: null,
      revision: 0,
      readable: true,
    });
  });

  test("a session of another owner is neither listed as a fork nor read as the source", async () => {
    const fork = await openedFork();
    const elsewhere = randomUUID();
    await db
      .update(sessions)
      .set({ ownerId: elsewhere })
      .where(eq(sessions.id, fork));

    expect((await linksOf(source, viewerOf(ASKER))).forks).toEqual([]);
    const detail = await createPostgresSessionReader(db).getSession(
      elsewhere,
      fork,
      viewerOf(ASKER),
    );
    expect(detail?.forked_from).toEqual({
      session_id: null,
      title: null,
      revision: 0,
      readable: false,
    });
  });

  test("an internal read, with no viewer, reads neither", async () => {
    const fork = await openedFork();

    expect(await linksOf(fork)).toEqual({
      forked_from: undefined,
      forks: undefined,
    });
  });
});
