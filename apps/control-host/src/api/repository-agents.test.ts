import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  listGitHubRepositoriesResponseSchema,
  repositoryRefOf,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import { makeFixtureRelease } from "@werft-ai/db/testing/spec-pins";
import { createGitHubAppDirectory } from "@werft-ai/forge-github";
import {
  createAgentGitHubService,
  createAuthorizationPolicy,
  createGitHubRepositoryService,
  type GitHubAppStore,
} from "@werft-ai/platform";
import { type FakeGitHub, startFakeGitHub } from "@werft-ai/testkit";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { testCatalog } from "../testing/catalog.ts";
import { fakeWebSessions } from "../testing/web-session.ts";
import { createApiApp } from "./app.ts";
import { registerAgentGitHubRoutes } from "./routes/github/agent-github.ts";
import { registerGitHubRepositoryRoutes } from "./routes/github/github-repositories.ts";

// The agents the console's repository list names, after what a manager turned
// on or off on the agent's own GitHub tab.

const WORKSPACE = randomUUID();
const ADMIN = randomUUID();
const APP_ID = 4242;
const INSTALLATION = 77;
const { cookieFor, identity, keyStore } = fakeWebSessions(WORKSPACE);
const cookie = cookieFor("owner", { userId: ADMIN });

const TAB = { id: randomUUID(), name: "Tab" };
const PINNED = { id: randomUUID(), name: "Pinned" };

let client: PGlite;
let github: FakeGitHub;
let app: ReturnType<typeof createApiApp>;
let role: "author" | "reviewer" = "author";

beforeAll(async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  await db
    .insert(schema.workspaces)
    .values({ id: WORKSPACE, slug: "acme", name: "Acme" });
  await db.insert(schema.users).values({
    id: ADMIN,
    email: "admin@example.invalid",
    displayName: "Owner",
  });
  await db
    .insert(schema.memberships)
    .values({ workspaceId: WORKSPACE, userId: ADMIN, role: "owner" });
  for (const { id, name } of [TAB, PINNED]) {
    await fixtureAgent(db, {
      id,
      workspaceId: WORKSPACE,
      managingTeamId: await fixtureTeam(db, WORKSPACE),
      slug: name.toLowerCase(),
      name,
    });
    await makeFixtureRelease(db, {
      workspaceId: WORKSPACE,
      agentId: id,
      ...(name === "Pinned" && {
        policyPins: {
          github: { repositories: ["app"], features: { review: true } },
        },
      }),
    });
  }

  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  github = await startFakeGitHub({
    appId: APP_ID,
    publicKey: keys.publicKey,
    installationId: INSTALLATION,
  });
  const at = new Date();
  const held = () => ({
    id: "app-row",
    workspaceId: WORKSPACE,
    appId: APP_ID,
    slug: "werft-test",
    name: "Werft test",
    htmlUrl: "https://github.com/apps/werft-test",
    clientId: null,
    permissions: {},
    permissionsCheckedAt: at,
    createdAt: at,
    updatedAt: at,
    apiBase: github.origin,
    role,
    privateKey: { updatedAt: at, updatedBy: null },
  });
  const apps = {
    get: async () => held(),
    list: async () => [held()],
    credentials: async (asked: string) =>
      asked === role ? [{ ...held(), privateKey: keys.privateKey }] : [],
  } as unknown as GitHubAppStore;

  const authorization = createAuthorizationPolicy({
    identity: schema.createDatabaseIdentityReader(db),
    agents: schema.createDatabaseAgentAuthority(db),
  });
  const store = schema.createPostgresCatalogRepositoryStore(db);
  const agents = schema.createPostgresAgentStore(db);
  app = createApiApp({
    identity,
    keyStore,
    hiddenAgentRefs: async () => ({
      agentIds: new Set(),
      releaseIds: new Set(),
    }),
    registerRoutes: (router) => {
      registerGitHubRepositoryRoutes(
        router,
        createGitHubRepositoryService({
          authorization,
          store,
          apps,
          pins: null,
          directory: createGitHubAppDirectory({ retryAfterBaseMs: 1 }),
          agents,
          repositoryCeiling: async () => null,
          changed: async () => {},
        }),
      );
      registerAgentGitHubRoutes(
        router,
        createAgentGitHubService({
          authorization,
          agents,
          store: schema.createPostgresAgentGitHubStore(db),
          catalog: testCatalog(),
          githubSettings: schema.createPostgresGitHubSettingsStore(db),
        }),
      );
    },
  });

  await github.createRepository("acme", "app", { "README.md": "hi\n" });
  await github.createRepository("acme", "docs", { "README.md": "hi\n" });
  for (const { github_repository_id, full_name } of (await listed())
    .repositories) {
    const name = full_name.split("/")[1] ?? "";
    await db.insert(schema.catalogRepositories).values({
      id: name,
      githubRepositoryId: github_repository_id,
      owner: "acme",
      name,
      url: `https://github.com/${full_name}.git`,
      branch: "main",
      source: "selection",
    });
  }
});

afterAll(async () => {
  await github?.stop();
  await client?.close();
});

async function call(method: "GET" | "PUT", path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    headers: {
      Cookie: cookie,
      "Content-Type": "application/json",
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  expect(response.status, text).toBe(200);
  return JSON.parse(text);
}

const listed = async () =>
  listGitHubRepositoriesResponseSchema.parse(
    await call("GET", `/v1/workspaces/${WORKSPACE}/github-repositories`),
  );

const turn = (repository: string, enabled: boolean) =>
  call("PUT", `/v1/agents/${TAB.id}/github/repository-access`, {
    repository: { ref: repositoryRefOf(repository) },
    enabled,
  });

/** Each repository's agents, and the count beside it in both lists. */
async function shown() {
  const { catalog, repositories } = await listed();
  return Object.fromEntries(
    catalog.map(({ id, agents, agent_count }) => [
      id,
      {
        agents,
        counts: [
          agent_count,
          repositories.find((one) => one.catalog_id === id)?.agent_count,
        ],
      },
    ]),
  );
}

test("an agent is listed on the repositories turned on for it, and gone once they are off", async () => {
  role = "author";
  expect(await shown()).toEqual({
    app: { agents: [PINNED], counts: [1, 1] },
    docs: { agents: [], counts: [0, 0] },
  });
  await turn("app", true);
  await turn("docs", true);
  expect(await shown()).toEqual({
    app: { agents: [PINNED, TAB], counts: [2, 2] },
    docs: { agents: [TAB], counts: [1, 1] },
  });
  await turn("app", false);
  expect(await shown()).toEqual({
    app: { agents: [PINNED], counts: [1, 1] },
    docs: { agents: [TAB], counts: [1, 1] },
  });
});

test("a reviewer App's repositories count the agents that review there", async () => {
  role = "author";
  await turn("app", true);
  role = "reviewer";
  const reviewing = async () =>
    Object.fromEntries(
      (await listed()).repositories.map((one) => [
        one.catalog_id,
        one.agent_count,
      ]),
    );
  expect(await reviewing()).toEqual({ app: 1, docs: 0 });
  await client.query(
    `UPDATE agent_github_settings
     SET features = jsonb_set(features, '{review}', 'true')`,
  );
  expect(await reviewing()).toEqual({ app: 2, docs: 1 });
});
