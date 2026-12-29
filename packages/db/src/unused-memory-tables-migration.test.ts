import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

const DROP = "20261229081626_drop_unused_memory_tables";
const UNUSED = [
  "memory_candidate_releases",
  "memory_candidates",
  "memory_derivations",
  "memory_promotions",
  "memory_tombstones",
];

let client: PGlite;
let before: string;

const installed = async () =>
  (
    await client.query<{ name: string }>(
      "SELECT tablename AS name FROM pg_tables WHERE tablename = ANY($1) ORDER BY 1",
      [UNUSED],
    )
  ).rows.map(({ name }) => name);

const upgrade = () =>
  migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });

async function installedBefore() {
  before = migrationsThrough(DROP, { exclusive: true });
  client = new PGlite();
  await migrate(drizzle(client), { migrationsFolder: before });
}

afterEach(async () => {
  await client?.close();
  rmSync(before, { recursive: true, force: true });
});

test("the memory tables nothing wrote are gone after the upgrade", async () => {
  await installedBefore();
  expect(await installed()).toEqual(UNUSED);
  await upgrade();
  expect(await installed()).toEqual([]);
}, 120_000);

test("a row in one of them keeps all five, and the upgrade still ends", async () => {
  await installedBefore();
  // What the row names is not what is under test.
  await client.exec("SET session_replication_role = replica");
  await client.exec(
    `INSERT INTO memory_tombstones (document_id, workspace_id, kind)
     VALUES (gen_random_uuid(), gen_random_uuid(), 'normal')`,
  );
  await client.exec("SET session_replication_role = origin");
  await upgrade();
  expect(await installed()).toEqual(UNUSED);
  expect(
    (await client.query("SELECT kind FROM memory_tombstones")).rows,
  ).toEqual([{ kind: "normal" }]);
}, 120_000);
