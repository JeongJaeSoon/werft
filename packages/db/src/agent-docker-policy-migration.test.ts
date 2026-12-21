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
    entry.tag.endsWith("_agent_docker_policy"),
  )?.tag ?? "agent_docker_policy";

let client: PGlite;
let before: string;

const insertAgent = (slug: string, policy?: string) =>
  client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id${policy === undefined ? "" : ", docker_policy"})
     VALUES (gen_random_uuid(), gen_random_uuid(), $1, $1, gen_random_uuid()${policy === undefined ? "" : ", $2"})`,
    policy === undefined ? [slug] : [slug, policy],
  );

const policyOf = async (slug: string) =>
  (
    await client.query<{ docker_policy: string }>(
      "SELECT docker_policy FROM agents WHERE slug = $1",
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

describe("the agent's docker policy", () => {
  test("an agent from before reads as repository, and so does one made without saying", async () => {
    expect(await policyOf("from-before")).toEqual([
      { docker_policy: "repository" },
    ]);
    await insertAgent("made-after");
    expect(await policyOf("made-after")).toEqual([
      { docker_policy: "repository" },
    ]);
  });

  test("repository and blocked are stored; any other value, and none, is refused", async () => {
    for (const policy of ["repository", "blocked"]) {
      await insertAgent(`stored-${policy}`, policy);
      expect(await policyOf(`stored-${policy}`)).toEqual([
        { docker_policy: policy },
      ]);
    }
    for (const policy of ["allowed", "true", "Blocked", ""]) {
      await expect(insertAgent(`refused-${policy}`, policy)).rejects.toThrow(
        "agents_docker_policy_check",
      );
    }
    await expect(
      client.query("UPDATE agents SET docker_policy = NULL WHERE slug = $1", [
        "made-after",
      ]),
    ).rejects.toThrow("docker_policy");
    expect(await policyOf("made-after")).toEqual([
      { docker_policy: "repository" },
    ]);
  });
});
