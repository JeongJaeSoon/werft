import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import {
  GITHUB_CEILING_DEFAULT,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  type GitHubCeiling,
  type GitHubCeilingInput,
  scopesForRole,
} from "@werft-ai/contracts";
import {
  callerFor,
  receiptActorOf,
  type SecretAudit,
  SecretKey,
} from "@werft-ai/platform";
import { fakeGitHubClientSecret } from "@werft-ai/platform/testing/github";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agentReleases,
  agents,
  githubWorkspaceSettings,
  memberships,
  receipts,
  users,
  workspaces,
} from "../schema.ts";
import { secretTransaction } from "../secrets/secret-values.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, newWorkspaceAdmin } from "../testing/people.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import {
  createPostgresGitHubAppStore,
  writeOAuthSecret,
} from "./github-apps.ts";
import {
  createPostgresGitHubSettingsStore,
  ensureRepositoryCeilingWhenUnset,
} from "./github-settings.ts";

const storedCeilings = async (db: Database): Promise<unknown[]> =>
  (
    await db
      .select({ ceiling: githubWorkspaceSettings.ceiling })
      .from(githubWorkspaceSettings)
  ).map((row) => row.ceiling);

test("the agents a feature is on for hold the paused ones, and not the archived", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  // Releases stand alone here: no version row behind them.
  await client.exec("SET session_replication_role = replica");
  const workspaceId = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: "counts", name: "Counts" });
  const add = async (
    status: "active" | "paused" | "archived",
    on: "review" | "workflows",
  ) => {
    const agentId = randomUUID();
    const activeReleaseId = `rel-${agentId}`;
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${agentId}`,
      name: status,
    });
    await db.insert(agentReleases).values({
      id: activeReleaseId,
      agentId,
      versionId: randomUUID(),
      cardSha256: "sha",
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
      policyPins: {},
      repositoryId: null,
    });
    await db.insert(agentGitHubSettings).values({
      agentId,
      workspaceId,
      repositories: [],
      features: { ...GITHUB_FEATURES_NONE, [on]: true },
      actionsAllow: [],
      updatedBy: null,
    });
    await db
      .update(agents)
      .set({ status, activeReleaseId, activationRevision: 0 })
      .where(eq(agents.id, agentId));
  };
  await add("active", "review");
  await add("paused", "review");
  await add("archived", "review");
  await add("archived", "workflows");
  expect(
    await createPostgresGitHubSettingsStore(db).agentsUsing(workspaceId),
  ).toEqual({ workflows: 0, actions: 0, checks: 0, review: 2 });
});

test("a workspace's first settings row allows the default GitHub features", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const id = randomUUID();
  await db.insert(workspaces).values({ id, slug: "fresh", name: "Fresh" });
  await ensureRepositoryCeilingWhenUnset(db, id);
  expect(await storedCeilings(db)).toEqual([
    { ...GITHUB_CEILING_DEFAULT, issues: false },
  ]);
});

// A release before the key's removal refuses a stored ceiling without it, so
// every write keeps it: read from the row, for a store's own read drops it.
describe("a stored ceiling keeps the retired issues key, off", () => {
  const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

  async function setup() {
    const client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const workspaceId = randomUUID();
    const userId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: "stored", name: "Stored" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "x",
      displayName: "Owner",
    });
    await db.insert(memberships).values({ workspaceId, userId, role: "owner" });
    const audit = (): SecretAudit => ({
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "owner",
          scopes: [...scopesForRole("owner")],
        },
        { kind: "web" },
        randomUUID(),
      ),
      receiptId: randomUUID(),
    });
    return { client, db, workspaceId, userId, audit };
  }

  test("when the ceiling is saved, the first time and again", async () => {
    const { client, db, workspaceId, userId } = await setup();
    await using _ = client;
    const store = createPostgresGitHubSettingsStore(db);
    const save = (ceiling: GitHubCeiling, revision: number) =>
      store.putCeiling({
        workspaceId,
        ceiling,
        revision,
        updatedBy: userId,
        actor: {
          principal: { kind: "user", id: userId },
          actor_user_id: userId,
          agent_id: null,
        },
        requestId: randomUUID(),
      });
    const first = { ...GITHUB_CEILING_DEFAULT, workflows: false };
    expect((await save(first, 0)).outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([{ ...first, issues: false }]);
    const second = { ...first, workflows: true };
    expect((await save(second, 1)).outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([{ ...second, issues: false }]);
  });

  test("when a first author App makes the row", async () => {
    const { client, db, workspaceId, audit } = await setup();
    await using _ = client;
    const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
      .privateKey.export({ type: "pkcs1", format: "pem" })
      .toString()
      .trim();
    const made = await createPostgresGitHubAppStore(db, key).put(
      workspaceId,
      { kind: "role", role: "author" },
      {
        appId: 11,
        slug: "app-11",
        name: "App 11",
        htmlUrl: "https://github.com/apps/app-11",
        clientId: "Iv23li11",
        permissions: { contents: "write", metadata: "read" },
        apiBase: "https://api.github.com",
      },
      pem,
      audit(),
    );
    expect(made.outcome).toBe("stored");
    expect(await storedCeilings(db)).toEqual([
      { ...GITHUB_CEILING_DEFAULT, issues: false },
    ]);
  });

  test("when an App's client secret makes the row", async () => {
    const { client, db, workspaceId, audit } = await setup();
    await using _ = client;
    await secretTransaction(db, key, (tx, keys) =>
      writeOAuthSecret(
        tx,
        keys,
        { id: randomUUID(), workspaceId },
        fakeGitHubClientSecret(),
        audit(),
      ),
    );
    expect(await storedCeilings(db)).toEqual([
      { ...GITHUB_CEILING_DEFAULT, issues: false },
    ]);
  });
});

test("a ceiling saved without `merge` keeps what is stored, and its receipt says so", async () => {
  await using client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const owner = await newWorkspaceAdmin(db);
  const workspaceId = owner.ownerId;
  const store = createPostgresGitHubSettingsStore(db);
  const { merge: _, ...features } = GITHUB_CEILING_NONE;
  const actor = receiptActorOf(owner);
  if (actor === null) throw new Error("the owner has no receipt actor");
  const save = async (ceiling: GitHubCeilingInput) => {
    const { revision } = await store.get(workspaceId);
    const requestId = randomUUID();
    const stored = await store.putCeiling({
      workspaceId,
      updatedBy: idOf(owner),
      actor,
      ceiling,
      revision,
      requestId,
    });
    const [receipt] = await db
      .select({ result: receipts.result })
      .from(receipts)
      .where(eq(receipts.requestId, requestId));
    expect(stored).toMatchObject({
      outcome: "stored",
      settings: await store.get(workspaceId),
    });
    expect(receipt?.result).toMatchObject({
      after: (await store.get(workspaceId)).ceiling,
    });
    return (await store.get(workspaceId)).ceiling;
  };
  const before = (await store.get(workspaceId)).ceiling.merge;
  expect((await save(features)).merge).toBe(before);
  for (const merge of [true, false]) {
    await save({ ...features, merge });
    expect(await save({ ...features, actions: true })).toEqual({
      ...features,
      actions: true,
      merge,
    });
  }
});
