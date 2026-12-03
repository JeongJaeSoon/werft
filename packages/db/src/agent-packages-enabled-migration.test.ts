import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_agent_packages_enabled"),
  )?.tag ?? "agent_packages_enabled";

let client: PGlite;
let before: string;

const insertAgent = (slug: string) =>
  client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id)
     VALUES (gen_random_uuid(), gen_random_uuid(), $1, $1, gen_random_uuid())`,
    [slug],
  );

const switchOf = async (slug: string) =>
  (
    await client.query<{ packages_enabled: boolean }>(
      "SELECT packages_enabled FROM agents WHERE slug = $1",
      [slug],
    )
  ).rows;

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  // The rows an agent names are not what is under test.
  await client.exec("SET session_replication_role = replica");
  await insertAgent("from-before");
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("the agent's switch on the public package registries", () => {
  test("an agent from before keeps reaching them", async () => {
    expect(await switchOf("from-before")).toEqual([{ packages_enabled: true }]);
  });

  test("an agent made after starts with them off", async () => {
    await insertAgent("made-after");
    expect(await switchOf("made-after")).toEqual([{ packages_enabled: false }]);
  });
});
