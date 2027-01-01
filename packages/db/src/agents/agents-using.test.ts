import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { UsingAgent, WorkspaceRole } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresExtensionBundleStore } from "../extensions/bundles/extension-bundles.ts";
import { createPostgresWorkspaceMcpStore } from "../extensions/mcp/workspace-mcp.ts";
import { createPostgresCatalogRepositoryStore } from "../github/catalog-repositories.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentGitHubSettings,
  agentMcpServerSettings,
  agentReleases,
  agents,
  agentUsage,
  extensionAttachments,
  memberships,
  sessions,
  users,
  workspaceMcpServers,
  workspaces,
} from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  releaseSpecColumns,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";

let client: PGlite;
let db: Database;

const workspaceId = randomUUID();
/** Sees every agent. */
const manager = randomUUID();
/** Administers `Beta` and is inside no other agent. */
const member = randomUUID();
const server = randomUUID();
const ids = { alpha: randomUUID(), beta: randomUUID(), gone: randomUUID() };
/** Another workspace, whose one agent uses the same names. */
const elsewhere = {
  workspaceId: randomUUID(),
  manager: randomUUID(),
  agent: randomUUID(),
};
const FAR = { id: elsewhere.agent, name: "Far" };
const ALPHA = { id: ids.alpha, name: "Alpha" };
const BETA = { id: ids.beta, name: "Beta" };

beforeAll(async () => {
  client = await migratedPGlite();
  // Attachments, releases and sessions stand alone: no foreign keys.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await db.insert(workspaces).values([
    { id: workspaceId, slug: "acme", name: "Acme" },
    { id: elsewhere.workspaceId, slug: "other", name: "Other" },
  ]);
  for (const [userId, role, workspace] of [
    [manager, "owner", workspaceId],
    [member, "member", workspaceId],
    [elsewhere.manager, "owner", elsewhere.workspaceId],
  ] as [string, WorkspaceRole, string][]) {
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: role,
    });
    await db
      .insert(memberships)
      .values({ workspaceId: workspace, userId, role });
  }
  for (const [name, id, workspace] of [
    ["Beta", ids.beta, workspaceId],
    ["Alpha", ids.alpha, workspaceId],
    ["Gone", ids.gone, workspaceId],
    ["Far", elsewhere.agent, elsewhere.workspaceId],
  ] as const) {
    await fixtureAgent(
      db,
      {
        id,
        workspaceId: workspace,
        managingTeamId: await fixtureTeam(db, workspace),
        slug: name.toLowerCase(),
        name,
      },
      name === "Beta" ? { userId: member } : undefined,
    );
    const releaseId = `rel-${id}`;
    await db.insert(agentReleases).values({
      id: releaseId,
      agentId: id,
      versionId: randomUUID(),
      cardSha256: "sha",
      connectionId: TEST_CONNECTION_ID,
      ...releaseSpecColumns(),
      runtimeConfigSnapshot: {},
      effectiveTools: [],
      policyPins: {
        github: {
          repositories: ["app"],
          features: { review: name === "Alpha" },
        },
      },
      repositoryId: null,
    });
    await db
      .update(agents)
      .set({
        activeReleaseId: releaseId,
        activationRevision: 0,
        ...(name === "Gone" && {
          status: "archived" as const,
          deletedAt: new Date(),
          deletedBy: manager,
        }),
      })
      .where(eq(agents.id, id));
    await db.insert(extensionAttachments).values({
      id: randomUUID(),
      workspaceId: workspace,
      scope: "agent",
      agentId: id,
      follows: true,
      name: "triage",
      mode: "required",
      createdBy: manager,
    });
  }
  await db.insert(extensionAttachments).values({
    id: randomUUID(),
    workspaceId,
    scope: "agent",
    agentId: ids.alpha,
    bundleId: randomUUID(),
    name: "release-notes",
    mode: "forbidden",
    createdBy: manager,
  });
  await db.insert(workspaceMcpServers).values({
    id: server,
    workspaceId,
    name: "tracker",
    url: "https://tracker.example.com/mcp",
    authKind: "none",
  });
});

afterAll(async () => {
  await client.close();
});

/** Every one here follows `triage`, so names no version. */
const following = (...using: UsingAgent[]) =>
  using.map((agent) => ({ ...agent, pinnedVersionId: null }));
const skillsFor = (userId: string) =>
  createPostgresExtensionBundleStore(db).agentsUsing(workspaceId, userId);
const serversFor = (userId: string) =>
  createPostgresWorkspaceMcpStore(db, null).agentsUsing(workspaceId, userId);
const repositoriesFor = (userId: string) =>
  createPostgresCatalogRepositoryStore(db).agentsUsing(workspaceId, userId);

test("names the agents that use each skill", async () => {
  // A forbidden attachment keeps a skill out: no one uses `release-notes`.
  expect(await skillsFor(manager)).toEqual(
    new Map([["triage", following(ALPHA, BETA)]]),
  );
});

test("names the agents that use each MCP server", async () => {
  expect((await serversFor(manager)).get(server)).toEqual([ALPHA, BETA]);
  const turned = (agentId: string, state: "on" | "off") =>
    db.insert(agentMcpServerSettings).values({
      agentId,
      workspaceId,
      serverId: server,
      state,
      stateAt: new Date(),
    });
  await turned(ids.beta, "on");
  await turned(ids.alpha, "off");
  expect((await serversFor(manager)).get(server)).toEqual([BETA]);
  await db.delete(agentMcpServerSettings);
});

test("gives each repository its agents and last use", async () => {
  expect((await repositoriesFor(manager)).get("app")).toEqual({
    author: [ALPHA, BETA],
    reviewer: [ALPHA],
  });
  const session = (
    createdAt: string,
    repositoryId: string | null,
    attachedRepositoryIds: string[] | null,
    ownerId = workspaceId,
  ) => ({
    id: randomUUID(),
    ownerId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId,
    attachedRepositoryIds,
    createdAt: new Date(createdAt),
  });
  await db
    .insert(sessions)
    .values([
      session("2026-12-01T00:00:00Z", "app", null),
      session("2026-12-03T00:00:00Z", "docs", ["app"]),
      session("2026-12-02T00:00:00Z", null, ["docs"]),
      session("2026-12-09T00:00:00Z", "app", null, randomUUID()),
    ]);
  expect(
    await createPostgresCatalogRepositoryStore(db).lastUses(workspaceId),
  ).toEqual(
    new Map([
      ["app", new Date("2026-12-03T00:00:00Z")],
      ["docs", new Date("2026-12-03T00:00:00Z")],
    ]),
  );
});

test("a repository names the agents whose settings hold it now, saved on the tab or pinned by the release", async () => {
  const used = async () => Object.fromEntries(await repositoriesFor(manager));
  const save = (repositories: string[], review: boolean) =>
    db
      .insert(agentGitHubSettings)
      .values({
        agentId: ids.alpha,
        workspaceId,
        repositories,
        features: {
          workflows: false,
          actions: false,
          checks: false,
          issues: false,
          review,
        },
        actionsAllow: [],
        updatedBy: manager,
      })
      .onConflictDoUpdate({
        target: agentGitHubSettings.agentId,
        set: { repositories, features: sql`excluded.features` },
      });
  const release = (agentId: string, columns: object) =>
    db
      .update(agentReleases)
      .set(columns)
      .where(eq(agentReleases.agentId, agentId));

  // Alpha has settings of its own, Beta its release's.
  await save(["docs", "tool"], false);
  expect(await used()).toEqual({
    app: { author: [BETA], reviewer: [] },
    docs: { author: [ALPHA], reviewer: [] },
    tool: { author: [ALPHA], reviewer: [] },
  });
  await save(["docs", "app"], true);
  expect(await used()).toEqual({
    app: { author: [ALPHA, BETA], reviewer: [ALPHA] },
    docs: { author: [ALPHA], reviewer: [ALPHA] },
  });
  // A session starts on its release's repository only without a row.
  await release(ids.alpha, { repositoryId: "start" });
  await release(ids.beta, { repositoryId: "start", policyPins: {} });
  expect(await used()).toEqual({
    app: { author: [ALPHA], reviewer: [ALPHA] },
    docs: { author: [ALPHA], reviewer: [ALPHA] },
    start: { author: [BETA], reviewer: [] },
  });
  // An agent with GitHub off uses none.
  await db
    .update(agents)
    .set({ githubEnabled: false })
    .where(eq(agents.id, ids.alpha));
  expect(await used()).toEqual({
    start: { author: [BETA], reviewer: [] },
  });

  await db
    .update(agents)
    .set({ githubEnabled: true })
    .where(eq(agents.id, ids.alpha));
  await db.delete(agentGitHubSettings);
  await release(ids.alpha, { repositoryId: null });
  await release(ids.beta, {
    repositoryId: null,
    policyPins: { github: { repositories: ["app"] } },
  });
});

test("an owner is told of their own workspace's agents alone", async () => {
  const theirs = [elsewhere.workspaceId, elsewhere.manager] as const;
  const skills = createPostgresExtensionBundleStore(db);
  const repositories = createPostgresCatalogRepositoryStore(db);
  expect((await skills.agentsUsing(...theirs)).get("triage")).toEqual(
    following(FAR),
  );
  expect(
    (await repositories.agentsUsing(...theirs)).get("app")?.author,
  ).toEqual([FAR]);
  expect((await skillsFor(manager)).get("triage")).toEqual(
    following(ALPHA, BETA),
  );
  expect((await repositoriesFor(manager)).get("app")?.author).toEqual([
    ALPHA,
    BETA,
  ]);
});

test("withholds an agent name the reader is not told of", async () => {
  // Open to the workspace, an agent is named to its members.
  expect((await skillsFor(member)).get("triage")).toEqual(
    following(ALPHA, BETA),
  );
  await db
    .insert(agentUsage)
    .values({ agentId: ids.alpha, workspaceId, scope: "private" });
  expect((await skillsFor(manager)).get("triage")).toEqual(
    following(ALPHA, BETA),
  );
  expect((await skillsFor(member)).get("triage")).toEqual(following(BETA));
  expect((await serversFor(member)).get(server)).toEqual([BETA]);
  expect((await repositoriesFor(member)).get("app")).toEqual({
    author: [BETA],
    reviewer: [],
  });
  // Outside the workspace nothing is named at all.
  expect((await skillsFor(randomUUID())).size).toBe(0);
});
