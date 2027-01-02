import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type GitHubRepositoryId,
  type SessionExtension,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  pluginNamesApart,
  type SessionCatalog,
  sourceNamesFor,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork } from "../../index.ts";
import * as schema from "../../schema.ts";
import {
  extensionBundles,
  memberships,
  receipts,
  sessions,
  users,
  workspaces,
} from "../../schema.ts";
import { testWorkerGateway } from "../../testing/gateway.ts";
import { launchSession, relaunchSession } from "../../testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../../testing/spec-pins.ts";
import { createPostgresSkillRepositoryStore } from "./skill-repositories.ts";

// Two repositories whose versions give the engine one plugin name: the
// session's create receipt records the name one of them is given instead, and
// every claim gives the worker that same name, worked out again from the
// versions the session pinned.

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
  models: [TEST_MODEL],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const BOTH = {
  qualified_extension_names: true,
  renamed_extension_plugins: true,
} as const;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

async function workspace() {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  const connectionId = randomUUID();
  await client.query(
    `INSERT INTO github_apps (id, workspace_id, role, app_id, slug, name, html_url, api_base)
     VALUES ($1, $2, 'author', 54, 's', 'n', 'https://github.com/apps/s', 'https://api.github.com')`,
    [connectionId, workspaceId],
  );
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `admin-${userId}@example.invalid`,
    displayName: "admin",
  });
  await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
  const caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    randomUUID(),
  );
  return { workspaceId, connectionId, caller };
}

/** A version read from GitHub repository `repositoryId`, whose manifest names plugin `slug`. */
async function version(
  workspaceId: string,
  name: string,
  slug: string,
  repositoryId: number,
): Promise<SessionExtension> {
  const id = randomUUID();
  const digest = randomUUID().replaceAll("-", "").repeat(2);
  await db.insert(extensionBundles).values({
    id,
    workspaceId,
    name,
    digest,
    label: name,
    source: "github",
    sizeBytes: 1,
    manifest: { schema: 1, slug, skills: [{ name: "x", has_scripts: false }] },
    git: {
      repository_id: repositoryId,
      path: "x",
      ref: "main",
      commit: "a".repeat(40),
      trigger: { kind: "manual", user_id: null },
    },
    version: 1,
  });
  return { bundle_id: id, name, digest, scope: "workspace" };
}

/** The session as create gives it: its pins, and the names the receipt records. */
async function created(pins: SessionExtension[], repositories: number[]) {
  const apart = pluginNamesApart(
    pins.map((pin, index) => ({
      name: pin.name,
      slug: "x",
      source: repositories[index] as GitHubRepositoryId,
    })),
  );
  const extensionPlugins = [...apart].map(([name, plugin_name]) => ({
    name,
    plugin_name,
  }));
  const input = {
    limits: { storageLimitBytes: 1e15 },
    principal: { ownerId: randomUUID() },
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId: await fixtureRelease(db),
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
    extensions: pins,
    extensionPlugins,
  };
  const unit = createPostgresSessionUnitOfWork(db);
  const accepted = await unit.acceptInputAtomic(input);
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return { sessionId: accepted.response.session_id, input, unit };
}

async function receiptPlugins(sessionId: string) {
  const rows = await db
    .select({ result: receipts.result })
    .from(receipts)
    .where(eq(receipts.operation, "create_session"));
  const row = rows.find(
    (r) => (r.result as { session_id?: string }).session_id === sessionId,
  );
  return (row?.result as { extension_plugins?: unknown }).extension_plugins;
}

function claim(
  launch: Awaited<ReturnType<typeof launchSession>>,
  capabilities?: typeof BOTH,
) {
  return gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      ...(capabilities === undefined ? {} : { capabilities }),
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
}

describe("a plugin name two repositories give the engine alike", () => {
  test("the receipt records the renamed one, and a claim after the repository was removed and added again gives the worker that name", async () => {
    const { workspaceId, connectionId, caller } = await workspace();
    // 0421's shape: an old version of y named "y:x" whose manifest names
    // plugin x, and another repository's "x:x".
    const old = await version(workspaceId, "y:x", "x", 11);
    const other = await version(workspaceId, "x:x", "x", 22);
    const { sessionId, input, unit } = await created([old, other], [11, 22]);
    const recorded = await receiptPlugins(sessionId);
    expect(recorded).toEqual([
      { name: "y:x", plugin_name: expect.stringMatching(/^x-[0-9a-f]{8}$/) },
    ]);
    // A replay answers the response alone.
    const replayed = await unit.acceptInputAtomic(input);
    expect(replayed.outcome).toBe("replayed");
    if (replayed.outcome === "replayed") {
      expect(replayed.response).not.toHaveProperty("extension_plugins");
    }
    const [row] = await db
      .select({ extensions: sessions.extensions })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    expect(row?.extensions).toEqual([old, other]);

    // Repository 11 is registered, removed and added again: it comes back
    // as the same row, and no version the session pinned changes.
    const store = createPostgresSkillRepositoryStore(db);
    const register = () =>
      store.register({
        workspaceId,
        id: randomUUID(),
        receiptId: randomUUID(),
        principal: caller,
        url: "https://github.com/acme/y",
        github: { repositoryId: 11, repository: "acme/y", ownerId: 70 },
        sourceNames: sourceNamesFor("acme/y"),
        ref: "main",
        connectionId,
        installationId: 40,
        access: "public",
        read: {
          discovery: "folders" as const,
          plugins: [],
          commit: "b".repeat(40),
          license: null,
          entries: [],
        },
        at: new Date(),
      });
    const first = await register();
    if (!("repository" in first)) throw new Error(first.outcome);
    expect(
      (
        await store.remove({
          workspaceId,
          id: first.repository.id,
          receiptId: randomUUID(),
          principal: caller,
        })
      ).outcome,
    ).toBe("removed");
    expect((await register()).outcome).toBe("restored");

    const launch = await launchSession(db, { sessionId });
    const claimed = await claim(launch, BOTH);
    const recordedName = (recorded as { plugin_name: string }[])[0]
      ?.plugin_name;
    expect(claimed.runtime_config.extensions).toEqual([
      {
        name: "y:x",
        digest: old.digest,
        scope: "workspace",
        plugin_name: recordedName,
      },
      { name: "x:x", digest: other.digest, scope: "workspace" },
    ]);
    // The same launch's retry is answered with the same names.
    const again = await claim(launch, BOTH);
    expect(again.runtime_config.extensions).toEqual(
      claimed.runtime_config.extensions,
    );
  }, 60_000);

  test("a worker that does not rename plugins is told to wait, before anything is bound, on a first claim and on a retry", async () => {
    const { workspaceId } = await workspace();
    const old = await version(workspaceId, "y:x", "x", 11);
    const other = await version(workspaceId, "x:x", "x", 22);
    const { sessionId } = await created([old, other], [11, 22]);
    const rowOf = () =>
      db.select().from(sessions).where(eq(sessions.id, sessionId));
    const first = await launchSession(db, { sessionId });
    const [before] = await rowOf();
    await expect(
      claim(first, {
        qualified_extension_names: true,
      } as unknown as typeof BOTH),
    ).rejects.toMatchObject({ status: 503, retryable: true });
    expect(await rowOf()).toMatchObject([
      { podId: null, leaseEpoch: before?.leaseEpoch, restoreAttemptId: null },
    ]);
    const launch = await relaunchSession(db, sessionId);
    await claim(launch, BOTH);
    const bound = await rowOf();
    await expect(
      claim(launch, {
        qualified_extension_names: true,
      } as unknown as typeof BOTH),
    ).rejects.toMatchObject({ status: 503, retryable: true });
    expect(await rowOf()).toEqual(bound);
  }, 60_000);

  test("one repository's versions alone are claimed by any worker, unrenamed", async () => {
    const { workspaceId } = await workspace();
    const a = await version(workspaceId, "x:x", "x", 22);
    const { sessionId } = await created([a], [22]);
    expect(await receiptPlugins(sessionId)).toBeUndefined();
    const launch = await launchSession(db, { sessionId });
    const claimed = await claim(launch, {
      qualified_extension_names: true,
    } as unknown as typeof BOTH);
    expect(claimed.runtime_config.extensions).toEqual([
      { name: "x:x", digest: a.digest, scope: "workspace" },
    ]);
    expect(claimed).not.toHaveProperty("registered_skills");
  }, 60_000);

  test("a claim names the folder of a catalog repository a skill was registered from, by the id GitHub gave it", async () => {
    await db.insert(schema.catalogRepositories).values(
      [22, null].map((githubRepositoryId, at) => ({
        id: `held-${at}`,
        githubRepositoryId,
        // Renamed since: the skill was registered under another name.
        owner: "acme",
        name: `renamed-${at}`,
        url: `https://github.com/acme/renamed-${at}.git`,
        branch: "main",
        source: "seed",
      })),
    );
    const { workspaceId } = await workspace();
    const inCatalog = await version(workspaceId, "x:x", "x", 22);
    const elsewhere = await version(workspaceId, "y:x", "x", 11);
    const pins = [inCatalog, elsewhere];
    const { sessionId } = await created(pins, [22, 11]);
    const claimed = await claim(await launchSession(db, { sessionId }), BOTH);
    expect(claimed.registered_skills).toEqual([
      { repository_id: "held-0", path: "x" },
    ]);
  }, 60_000);

  test("a claim fails closed, naming the bundle and binding nothing, when either pinned version has no row", async () => {
    for (const gone of [0, 1]) {
      const { workspaceId } = await workspace();
      const old = await version(workspaceId, "y:x", "x", 11);
      const other = await version(workspaceId, "x:x", "x", 22);
      const { sessionId } = await created([old, other], [11, 22]);
      const missing = [old, other][gone] as SessionExtension;
      await db
        .delete(extensionBundles)
        .where(eq(extensionBundles.id, missing.bundle_id));
      const launch = await launchSession(db, { sessionId });
      const rowOf = () =>
        db.select().from(sessions).where(eq(sessions.id, sessionId));
      const before = await rowOf();
      await expect(claim(launch, BOTH)).rejects.toThrow(
        `session pins extension bundle ${missing.bundle_id}, which has no row`,
      );
      expect(await rowOf()).toEqual(before);
    }
  }, 60_000);
});
