import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
  keepRepositoryNumbers,
  numberOwnAppRepository,
  numberRepository,
} from "./catalog-repositories.ts";
import { insertRepositoryRow, removeRepositoryRow } from "./setting-section.ts";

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

const pick = (
  replaces?: Replaces,
  of: Pick<typeof fresh, "githubRepositoryId" | "name" | "url"> = fresh,
) =>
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
    ...of,
    replaces,
  });
/** The repository of that number, under the name it has on GitHub now. */
const renamed = (githubRepositoryId: number, name: string) => ({
  githubRepositoryId,
  name,
  url: urlOf(name),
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

test("two repositories that swapped names both take the name GitHub has, by a pick of either", async () => {
  const swapped = ["app docs #41", "docs app #50"];
  // GitHub: 41 is org/docs, 50 is org/app.
  expect(await pick(undefined, renamed(41, "docs"))).toEqual({
    outcome: "name_held",
    id: "docs",
  });
  expect(await rows()).toEqual(["app app #41", "docs docs #50"]);
  expect(
    await pick({ id: "docs", now: renamedTo("app") }, renamed(41, "docs")),
  ).toMatchObject({
    outcome: "resolved",
    created: false,
    changed: true,
    repository: { id: "app", name: "docs", url: urlOf("docs") },
  });
  expect(await rows()).toEqual(swapped);
  const [receipt] = (
    await client.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = 'resolve_repository'",
    )
  ).rows;
  expect(receipt?.result).toMatchObject({
    repository_id: "app",
    full_name: "org/docs",
    previous_full_name: "org/app",
    replaced_repository_id: "docs",
    replaced_renamed_to: "org/app",
  });
  // And back, by the other one.
  await pick({ id: "app", now: renamedTo("app") }, renamed(50, "docs"));
  expect(await rows()).toEqual(["app app #41", "docs docs #50"]);
});

test("one that took the name another left follows it, and the other takes its new one", async () => {
  // GitHub: 41 went from app to app-old, 50 from docs to app.
  await pick({ id: "app", now: renamedTo("app-old") }, renamed(50, "app"));
  expect(await rows()).toEqual(["app app-old #41", "docs app #50"]);
});

test("names passed on among three repositories are all followed, and none is where a fourth has one", async () => {
  await client.query(
    `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, github_repository_id)
     VALUES ('web', 'org', 'web', 'https://github.com/org/web.git', 'main', 'seed', 70),
            ('kept', 'org', 'kept', 'https://github.com/org/kept.git', 'main', 'seed', 80)`,
  );
  // GitHub: 41 is docs, 50 is web, 70 is app.
  const first = renamed(41, "docs");
  const now = renamedTo("web");
  expect(await pick({ id: "docs", now }, first)).toEqual({
    outcome: "name_held",
    id: "web",
  });
  expect(
    await pick(
      { id: "docs", now, next: [{ id: "web", now: renamedTo("kept") }] },
      first,
    ),
  ).toEqual({ outcome: "name_held", id: "kept" });
  expect(await rows()).toEqual([
    "app app #41",
    "docs docs #50",
    "kept kept #80",
    "web web #70",
  ]);
  await pick(
    { id: "docs", now, next: [{ id: "web", now: renamedTo("app") }] },
    first,
  );
  expect(await rows()).toEqual([
    "app docs #41",
    "docs web #50",
    "kept kept #80",
    "web app #70",
  ]);
  const [receipt] = (
    await client.query<{ result: Record<string, unknown> }>(
      "SELECT result FROM receipts WHERE operation = 'resolve_repository'",
    )
  ).rows;
  expect(receipt?.result.also_renamed).toEqual([
    { repository_id: "web", renamed_to: "org/app" },
  ]);
});

test("a repository taken out is told in the receipt with who did it, and no session, message or pull request of it changes", async () => {
  const sessionId = randomUUID();
  await db.insert(schema.sessions).values({
    id: sessionId,
    ownerId: workspaceId,
    workspaceId,
    repoUrl: urlOf("app"),
    repositoryId: "app",
    branch: "main",
    createdByUserId: userId,
  });
  await db.insert(schema.sessionOutcomes).values({
    id: randomUUID(),
    ownerId: workspaceId,
    sessionId,
    type: "github_pull_request",
    url: "https://github.com/org/app/pull/7",
    repositoryId: "app",
    externalId: "7",
    state: "merged",
    stateChangedAt: new Date(),
  });
  // Every table, but those a change of the catalog itself is written in.
  const rest = async () => {
    const { rows: tables } = await client.query<{ name: string }>(
      `SELECT format('%I', tablename) AS name FROM pg_tables WHERE schemaname = 'public'
       AND tablename NOT IN ('catalog_repositories', 'receipts', 'settings_generation') ORDER BY 1`,
    );
    const read: Record<string, unknown[]> = {};
    for (const { name } of tables)
      read[name] = (
        await client.query(`SELECT to_jsonb(t)::text AS row FROM ${name} t`)
      ).rows;
    return read;
  };
  const before = await rest();
  expect(before.sessions?.length).toBe(1);
  expect(before.session_outcomes?.length).toBe(1);
  await pick({ id: "app", now: null });
  expect(await rest()).toEqual(before);
  const receipts = await client.query(
    `SELECT actor ->> 'actor_user_id' AS by, result ->> 'replaced_repository_id' AS removed
     FROM receipts WHERE operation = 'resolve_repository'`,
  );
  expect(receipts.rows).toEqual([{ by: userId, removed: "app" }]);
  const gone = await client.query(
    "SELECT removed_by, name FROM catalog_repositories WHERE id = 'app' AND removed_at IS NOT NULL",
  );
  expect(gone.rows).toEqual([{ removed_by: userId, name: "app" }]);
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
  await numberOwnAppRepository(database, { id: "both", githubId: 51 });
  await client.query(
    "UPDATE catalog_repositories SET github_repository_id = NULL WHERE id = 'app'",
  );
  await numberOwnAppRepository(database, { id: "app", githubId: 41 });
  expect(await ownNumbers()).toEqual({ both: 50, ghe: undefined, own: 60 });
  expect(await rows()).toContain("app app #-");

  // The console App's row of the same repository has the number too.
  await client.query(
    "UPDATE catalog_repositories SET name = 'own' WHERE id = 'app'",
  );
  await numberRepository(database, { owner: "org", name: "own", githubId: 60 });
  expect(await rows()).toEqual(
    expect.arrayContaining(["app own #60", "own own #60"]),
  );
});

describe("a repository with an App of its own keeps the number it was known by", () => {
  const own = (id: string, name: string, number: number | null) =>
    client.query(
      `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, auth_kind, auth, credential_source, github_repository_id)
       VALUES ($1, 'org', $2, 'https://github.com/org/' || $2 || '.git', 'main', 'console', 'github_app_explicit',
         jsonb_build_object('kind', 'github_app', 'app_id', 1, 'installation_id', 2, 'stored', 'repository:' || $1::text), 'stored', $3)`,
      [id, name, number],
    );

  /** Registered after the removals of this file's tests, an hour from now. */
  const ownLater = async () => {
    await own("later", "app", null);
    await client.exec(
      "UPDATE catalog_repositories SET created_at = now() + interval '2 hours' WHERE id = 'later'",
    );
  };

  test("when the console App's is replaced by the one made again under its name", async () => {
    await own("own", "app", null);
    expect(await ownNumbers()).toEqual({ own: 41 });
    await pick({ id: "app", now: null });
    expect(await ownNumbers()).toEqual({ own: 41 });
  });

  test("when the console App's goes on under a new name, and another has the one before", async () => {
    await own("own", "app", null);
    await pick({ id: "app", now: renamedTo("app-v1") });
    expect(await ownNumbers()).toEqual({ own: 41 });
  });

  test("when the console App's follows a rename", async () => {
    await own("own", "app", null);
    await pick(undefined, renamed(41, "app-v1"));
    expect(await ownNumbers()).toEqual({ own: 41 });
  });

  test("when the same repository is picked for the console's App under a new name", async () => {
    await own("own", "own", 60);
    expect(await pick(undefined, renamed(60, "renamed"))).toMatchObject({
      outcome: "resolved",
      created: true,
    });
    expect(await ownNumbers()).toEqual({ own: 60 });
    await numberOwnAppRepository(database, { id: "own", githubId: 61 });
    expect(await ownNumbers()).toEqual({ own: 60 });
  });

  test("when another server took the console App's row out and made one for the new repository", async () => {
    await own("own", "app", null);
    await client.exec(
      `UPDATE catalog_repositories SET removed_at = now() + interval '1 hour' WHERE id = 'app';
       INSERT INTO catalog_repositories (id, owner, name, url, branch, source, github_repository_id)
       VALUES ('app-2', 'org', 'app', 'https://github.com/org/app.git', 'main', 'selection', 42)`,
    );
    expect(await ownNumbers()).toEqual({ own: 41 });
    // One registered after that is for the repository that has the name now.
    await client.exec("DELETE FROM catalog_repositories WHERE id = 'own'");
    await ownLater();
    expect(await ownNumbers()).toEqual({ later: 42 });
  });

  test("from the start of a server on, whatever another release does to the names", async () => {
    await own("own", "app", null);
    expect(await keepRepositoryNumbers(database)).toBe(1);
    // A release that keeps no numbers of these gives the name to another.
    await client.exec(
      `UPDATE catalog_repositories SET name = 'app-v1' WHERE id = 'app';
       UPDATE catalog_repositories SET name = 'app' WHERE id = 'docs'`,
    );
    expect(await keepRepositoryNumbers(database)).toBe(0);
    expect(await ownNumbers()).toEqual({ own: 41 });
  });

  test("and both are listed, the console App's first", async () => {
    await own("a-own", "app", 41);
    const listed =
      await createPostgresCatalogRepositoryStore(database).listAgentChoosable();
    expect(listed.map(({ id }) => id)).toEqual(["app", "docs", "a-own"]);
  });

  test("when one registered under its name later is numbered", async () => {
    await own("own", "app", null);
    await client.exec(
      "UPDATE catalog_repositories SET removed_at = now() + interval '1 hour' WHERE id = 'app'",
    );
    await ownLater();
    expect(await ownNumbers()).toEqual({ own: 41, later: undefined });
    await numberOwnAppRepository(database, { id: "later", githubId: 42 });
    expect(await ownNumbers()).toEqual({ own: 41, later: 42 });
  });

  const registerAgain = () =>
    insertRepositoryRow(
      database,
      {
        id: "again",
        entry: {
          url: urlOf("app"),
          branch: "main",
          auth: {
            kind: "github_app",
            app_id: 1,
            installation_id: 2,
            stored: "repository:again",
          },
        } as never,
      },
      { createdBy: userId, origin: "import", network: null },
    );

  test("when it is registered again, as a new entry that asks GitHub for its own", async () => {
    await own("own", "app", null);
    await registerAgain();
    expect(await ownNumbers()).toEqual({ own: 41, again: undefined });
    await numberOwnAppRepository(database, { id: "again", githubId: 42 });
    expect(await ownNumbers()).toEqual({ own: 41, again: 42 });
  });

  test("and one registered again once it is removed asks GitHub too", async () => {
    await own("own", "app", null);
    await removeRepositoryRow(database, "own", userId);
    await registerAgain();
    expect(await ownNumbers()).toEqual({ again: undefined });
  });
});
