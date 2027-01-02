import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createRepositoryNetworkCarry } from "../sessions/settings-document.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  createPostgresCatalogRepositoryStore,
  numberRepository,
} from "./catalog-repositories.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  for (const [id, url, network, removed] of [
    ["ghe", "https://ghe.lan:8443/org/app.git", null, false],
    ["dotcom", "https://github.com/org/app.git", null, false],
    ["said", "https://github.com/org/said.git", "public", false],
    ["gone", "https://ghe.lan:8443/org/gone.git", null, true],
  ] as const) {
    await client.query(
      `INSERT INTO catalog_repositories (id, owner, name, url, branch, source, network, removed_at)
       VALUES ($1, 'org', $1, $2, 'main', 'seed', $3, ${removed ? "now()" : "NULL"})`,
      [id, url, network],
    );
  }
});

afterEach(async () => {
  await client.close();
});

test("the pass reads the rows not removed with no network, and carries one to private once", async () => {
  const carry = createRepositoryNetworkCarry(db);
  expect(await carry.unjudged()).toEqual([
    { id: "dotcom", url: "https://github.com/org/app.git" },
    { id: "ghe", url: "https://ghe.lan:8443/org/app.git" },
  ]);
  expect((await carry.carryOperatorPrivate("ghe")).outcome).toBe("carried");
  // Another replica, or the next start: the row already says its network.
  expect((await carry.carryOperatorPrivate("ghe")).outcome).toBe("unchanged");
  // Neither a row that says its network nor a removed one is written.
  expect((await carry.carryOperatorPrivate("said")).outcome).toBe("unchanged");
  expect((await carry.carryOperatorPrivate("gone")).outcome).toBe("unchanged");
  expect(await carry.unjudged()).toEqual([
    { id: "dotcom", url: "https://github.com/org/app.git" },
  ]);
  const { rows } = await client.query<{ id: string; network: string | null }>(
    "SELECT id, network FROM catalog_repositories ORDER BY id",
  );
  expect(rows).toEqual([
    { id: "dotcom", network: null },
    { id: "ghe", network: "private" },
    { id: "gone", network: null },
    { id: "said", network: "public" },
  ]);
});

test("what grants read carries each row's network; what the console lists does not", async () => {
  await createRepositoryNetworkCarry(db).carryOperatorPrivate("ghe");
  const store = createPostgresCatalogRepositoryStore(db);
  const read = await store.readCatalog();
  expect(read?.map(({ id, network }) => [id, network ?? null])).toEqual([
    ["dotcom", null],
    ["ghe", "private"],
    ["said", "public"],
  ]);
  for (const row of await store.listActive()) {
    expect([row.id, "network" in row]).toEqual([row.id, false]);
  }
});

test("a repository is tied to GitHub's number once, by its name in any case, and never to one another row holds", async () => {
  const database = db as unknown as Database;
  const numbers = async () =>
    Object.fromEntries(
      (
        await client.query<{ id: string; number: number | null }>(
          "SELECT id, github_repository_id::int AS number FROM catalog_repositories",
        )
      ).rows.map(({ id, number }) => [id, number]),
    );
  await numberRepository(database, { owner: "Org", name: "SAID", githubId: 7 });
  expect(await numbers()).toEqual({
    dotcom: null,
    ghe: null,
    gone: null,
    said: 7,
  });
  // Another repository took the name: the row stays with the one it had.
  await numberRepository(database, { owner: "org", name: "said", githubId: 8 });
  await numberRepository(database, {
    owner: "org",
    name: "dotcom",
    githubId: 7,
  });
  await numberRepository(database, { owner: "org", name: "gone", githubId: 9 });
  // One read without the console's App is not that App's to number.
  const authKind = (kind: string) =>
    client.query(
      "UPDATE catalog_repositories SET auth_kind = $1 WHERE id = $2",
      [kind, "dotcom"],
    );
  await authKind("none");
  await numberRepository(database, {
    owner: "org",
    name: "dotcom",
    githubId: 10,
  });
  await authKind("github_app");
  expect(await numbers()).toEqual({
    dotcom: null,
    ghe: null,
    gone: null,
    said: 7,
  });
});

test("a rename to another git host drops the network judged for the old one; a rename on the same host keeps it", async () => {
  const database = db as unknown as Database;
  const workspaceId = randomUUID();
  const userId = randomUUID();
  await db
    .insert(schema.workspaces)
    .values({ id: workspaceId, slug: "acme", name: "Acme" });
  await db
    .insert(schema.users)
    .values({ id: userId, email: "admin@example.com", displayName: "A" });
  await db
    .insert(schema.memberships)
    .values({ workspaceId, userId, role: "owner" });
  const agentId = await fixtureAgent(database, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: await fixtureTeam(database, workspaceId),
    slug: "picker",
    name: "Picker",
  });
  await client.query(
    "UPDATE catalog_repositories SET github_repository_id = 41, network = 'private' WHERE id = 'ghe'",
  );
  await client.query(
    "UPDATE catalog_repositories SET github_repository_id = 42 WHERE id = 'said'",
  );
  const store = createPostgresCatalogRepositoryStore(database);
  for (const [githubRepositoryId, name] of [
    [41, "moved"],
    [42, "renamed"],
  ] as const) {
    const picked = await store.resolve({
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
      base: name,
      githubRepositoryId,
      owner: "org",
      name,
      url: `https://github.com/org/${name}.git`,
      branch: "main",
    });
    expect([name, picked.outcome === "resolved" && picked.changed]).toEqual([
      name,
      true,
    ]);
  }
  const { rows } = await client.query<{
    id: string;
    url: string;
    network: string | null;
  }>(
    "SELECT id, url, network FROM catalog_repositories WHERE id IN ('ghe', 'said') ORDER BY id",
  );
  expect(rows).toEqual([
    { id: "ghe", url: "https://github.com/org/moved.git", network: null },
    {
      id: "said",
      url: "https://github.com/org/renamed.git",
      network: "public",
    },
  ]);
});
