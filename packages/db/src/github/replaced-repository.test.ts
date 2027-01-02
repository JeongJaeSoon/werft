import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { callerFor, settingsView } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresInstallationSettingsStore } from "../sessions/installation-settings.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresAgentGitHubStore } from "./agent-github.ts";
import {
  createPostgresCatalogRepositoryStore,
  numberOwnAppRepository,
  numberRepository,
} from "./catalog-repositories.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let database: Database;
const workspaceId = randomUUID();
const userId = randomUUID();
let agentId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  database = db as unknown as Database;
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  await db
    .insert(schema.users)
    .values({ id: userId, email: "admin@example.com", displayName: "A" });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  agentId = await fixtureAgent(database, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: await fixtureTeam(database, workspaceId),
    slug: "picker",
    name: "Picker",
  });
  await client.query(
    `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, github_repository_id)
     VALUES ('app', 'org', 'app', 'https://github.com/org/app.git', 'main', 'seed', 41),
            ('docs', 'org', 'docs', 'https://github.com/org/docs.git', 'main', 'seed', 50)`,
  );
});

afterEach(async () => {
  await client.close();
});

const urlOf = (name: string) => `https://github.com/org/${name}.git`;
const renamedTo = (name: string) => ({ owner: "org", name, url: urlOf(name) });
/** Repository 42, which has the name `app` on GitHub now. */
const fresh = {
  base: "app",
  githubRepositoryId: 42,
  owner: "org",
  name: "app",
  url: urlOf("app"),
  branch: "main",
};
type Replaces = Parameters<
  ReturnType<typeof createPostgresCatalogRepositoryStore>["resolve"]
>[0]["replaces"];

const pick = (replaces?: Replaces) =>
  createPostgresCatalogRepositoryStore(database).resolve({
    workspaceId,
    userId,
    actor: {
      principal: { kind: "user", id: userId },
      actor_user_id: userId,
      agent_id: null,
    },
    requestId: null,
    receiptId: randomUUID(),
    agentId,
    ...fresh,
    replaces,
  });

const rows = async () =>
  (
    await client.query<{ row: string }>(
      `SELECT id || ' ' || name || ' #' || coalesce(github_repository_id::text, '-') AS row
       FROM catalog_repositories WHERE removed_at IS NULL ORDER BY id`,
    )
  ).rows.map(({ row }) => row);

test("the name passes to another repository only when the pick names the one that has it", async () => {
  expect(await pick()).toEqual({ outcome: "name_held", id: "app" });
  expect(await pick({ id: "docs", now: null })).toEqual({
    outcome: "name_held",
    id: "app",
  });
  expect(await rows()).toEqual(["app app #41", "docs docs #50"]);

  expect(await pick({ id: "app", now: null })).toMatchObject({
    outcome: "resolved",
    created: true,
    changed: true,
    removed: "app",
    repository: { id: "app-2", name: "app", github_repository_id: 42 },
  });
  expect(await rows()).toEqual(["app-2 app #42", "docs docs #50"]);
  const receipts = await client.query<{ result: Record<string, unknown> }>(
    "SELECT result FROM receipts WHERE operation = 'resolve_repository'",
  );
  expect(receipts.rows.map(({ result }) => result)).toMatchObject([
    {
      repository_id: "app-2",
      replaced_repository_id: "app",
      replaced_github_repository_id: 41,
      replaced_renamed_to: null,
    },
  ]);
});

test("a repository renamed on GitHub keeps its row under its new name when another takes the old one", async () => {
  const picked = await pick({ id: "app", now: renamedTo("app-v1") });
  expect(picked).toMatchObject({ outcome: "resolved", created: true });
  expect(picked).not.toHaveProperty("removed");
  expect(await rows()).toEqual([
    "app app-v1 #41",
    "app-2 app #42",
    "docs docs #50",
  ]);
});

test("a new name a third row has is not taken from it", async () => {
  expect(await pick({ id: "app", now: renamedTo("docs") })).toEqual({
    outcome: "name_held",
    id: "docs",
  });
  expect(await rows()).toEqual(["app app #41", "docs docs #50"]);
});

test("the agent works in the new repository in the place of the one before, with the others kept", async () => {
  const set = (replaces?: Replaces) =>
    createPostgresAgentGitHubStore(database).setRepository({
      workspaceId,
      agentId,
      enabled: true,
      expectedRevision: undefined,
      target: {
        kind: "github",
        resolve: { ...fresh, receiptId: randomUUID(), replaces },
        pin: null,
      },
      userId,
      principal: callerFor(
        {
          kind: "user",
          id: userId,
          workspace_id: workspaceId,
          role: "owner",
          scopes: ["sessions:read", "sessions:write"],
        },
        { kind: "web" },
        randomUUID(),
      ),
      check: () => {},
    });
  await db.insert(schema.agentGitHubSettings).values({
    agentId,
    workspaceId,
    repositories: ["app", "docs"],
    features: {
      workflows: false,
      actions: false,
      checks: false,
      review: false,
    },
    actionsAllow: [],
    updatedBy: userId,
  });
  const listed = async () =>
    (
      await client.query<{ repositories: string[] }>(
        "SELECT repositories FROM agent_github_settings",
      )
    ).rows[0]?.repositories;

  expect(await set()).toEqual({ outcome: "name_held", id: "app" });
  expect(await listed()).toEqual(["app", "docs"]);
  expect(await set({ id: "app", now: null })).toMatchObject({
    outcome: "saved",
    repository: { id: "app-2" },
  });
  expect(await listed()).toEqual(["docs", "app-2"]);

  // One the agent has already, under the name another of its rows had.
  await client.exec(
    `UPDATE catalog_repositories SET name = 'app-v2' WHERE id = 'app-2';
     UPDATE catalog_repositories SET name = 'app' WHERE id = 'docs'`,
  );
  expect(await set({ id: "docs", now: null })).toMatchObject({
    outcome: "saved",
    repository: { id: "app-2", name: "app" },
  });
  expect(await listed()).toEqual(["app-2"]);
});

/** Each repository with an App of its own, and the number it is asked for by. */
async function ownNumbers(): Promise<Record<string, number | undefined>> {
  const settings = await createPostgresInstallationSettingsStore(
    database,
    null,
  ).read();
  return Object.fromEntries(
    Object.entries(settingsView(settings, () => "").repositories).map(
      ([id, { githubId }]) => [id, githubId],
    ),
  );
}

test("a repository with an App of its own is asked for by GitHub's number once that is known", async () => {
  await client.query(
    `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, auth_kind, auth, credential_source)
     SELECT id, 'org', name, 'https://' || host || '/org/' || name || '.git', 'main', 'console', 'github_app_explicit',
            jsonb_build_object('kind', 'github_app', 'app_id', 1, 'installation_id', 2, 'stored', 'repository:' || id), 'stored'
     FROM (VALUES ('own', 'own', 'github.com'), ('both', 'docs', 'github.com'), ('ghe', 'docs', 'ghe.example.com')) AS own(id, name, host)`,
  );
  // The console's App numbered `docs`; another host's is another repository.
  expect(await ownNumbers()).toEqual({
    both: 50,
    ghe: undefined,
    own: undefined,
  });
  await numberOwnAppRepository(database, { id: "own", githubId: 60 });
  await numberOwnAppRepository(database, { id: "both", githubId: 50 });
  expect(await ownNumbers()).toEqual({ both: 50, ghe: undefined, own: 60 });

  // The number it has stays, and the console App's rows are not its to number.
  await numberOwnAppRepository(database, { id: "own", githubId: 61 });
  await client.query(
    "UPDATE catalog_repositories SET github_repository_id = NULL WHERE id = 'app'",
  );
  await numberOwnAppRepository(database, { id: "app", githubId: 41 });
  expect(await ownNumbers()).toEqual({ both: 50, ghe: undefined, own: 60 });
  expect(await rows()).toContain("app app #-");

  // The console App's row of the same repository takes the number over.
  await client.query(
    "UPDATE catalog_repositories SET name = 'own' WHERE id = 'app'",
  );
  await numberRepository(database, { owner: "org", name: "own", githubId: 60 });
  expect(await rows()).toContain("app own #60");
  expect(await ownNumbers()).toEqual({ both: 50, ghe: undefined, own: 60 });

  // So does a pick.
  await client.query(
    "UPDATE catalog_repositories SET name = 'app', github_repository_id = 42 WHERE id = 'own'",
  );
  expect(await pick()).toMatchObject({ outcome: "resolved", created: true });
  expect(await rows()).toContain("app-2 app #42");
  expect(await ownNumbers()).toEqual({ both: 50, ghe: undefined, own: 42 });
});
