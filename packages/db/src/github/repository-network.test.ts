import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { createRepositoryNetworkCarry } from "../sessions/settings-document.ts";
import { createPostgresCatalogRepositoryStore } from "./catalog-repositories.ts";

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
