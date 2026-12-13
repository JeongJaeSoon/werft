import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AcceptSessionInput,
  CHECKPOINT_ROOT_PARENT,
  type CheckpointFence,
  FORK_REVISION,
  type ForkedCheckpoint,
  forkSessionId,
  type SessionCatalog,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCheckpointStore } from "../checkpoints/checkpoint-store.ts";
import {
  createPostgresSessionUnitOfWork,
  createSessionUnitOfWorkWithoutSurface,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  checkpointOutputs,
  checkpoints,
  sessionForks,
  sessionLinks,
  sessions,
  turns,
  users,
} from "../schema.ts";
import { commitCheckpoint } from "../testing/checkpoints.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession, sessionClaim } from "../testing/sessions.ts";
import {
  fixtureRelease,
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { withoutSurface } from "./input-participation.ts";
import { createPostgresSessionForks } from "./session-forks.ts";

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
    outputs: [{ bytes: 7, key }],
    outputsDigest: digest(),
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
        firstInput: "x",
        requestKey: "other-owner",
        sourceSessionId: source,
      }),
    ).toEqual({ outcome: "not_found" });
    expect(await db.select().from(sessionForks)).toHaveLength(0);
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

    expect(await collection.readPushPinnedRevisions(source)).toEqual([0]);
    await forks.recordCopy(made.fork.id, { status: "pending" });
    expect(await collection.readPushPinnedRevisions(source)).toEqual([0]);

    await forks.recordCopy(made.fork.id, {
      status: "copied",
      checkpoint: copiedCheckpoint(made.fork.id),
    });

    expect(await collection.readPushPinnedRevisions(source)).toEqual([]);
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
    ).toEqual(fork.checkpoint.outputs);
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
    expect(row.settledAt).not.toBeNull();
    // The source is read, never written.
    expect(origin?.checkpointRevision).toBe(0);
    expect(origin?.forkedFromSessionId).toBeNull();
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
      await forks.refuseOpen(askerOf(who), fork.id);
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
    await forks.refuseOpen(askerOf(ASKER), refused.id);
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
    await forks.refuseOpen(askerOf(ASKER), made.fork.id);

    expect((await forkRow(made.fork.id)).status).toBe("opened");
    expect(await forks.failedUncleaned(10)).toEqual([refused.id]);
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
