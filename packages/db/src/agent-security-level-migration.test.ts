import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_agent_security_level"),
  )?.tag ?? "agent_security_level";

let client: PGlite;
let before: string;

const insertAgent = (slug: string, level?: string) =>
  client.query(
    `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id${level === undefined ? "" : ", security_level"})
     VALUES (gen_random_uuid(), gen_random_uuid(), $1, $1, gen_random_uuid()${level === undefined ? "" : ", $2"})`,
    level === undefined ? [slug] : [slug, level],
  );

const levelOf = async (slug: string) =>
  (
    await client.query<{ security_level: string }>(
      "SELECT security_level FROM agents WHERE slug = $1",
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

describe("the agent's security level", () => {
  test("every ALTER gives up after 30 s rather than queue the agents table's writers behind a lock", () => {
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${TAG}.sql`),
      "utf8",
    )
      .split("--> statement-breakpoint")
      .map((statement) =>
        statement
          .split("\n")
          .filter((line) => !line.startsWith("--"))
          .join("\n")
          .trim(),
      );
    expect(statements[0]).toBe("SET lock_timeout = '30s';");
    expect(statements.at(-1)).toBe("RESET lock_timeout;");
  });

  test("an agent from before reads as standard, and so does one made without saying", async () => {
    expect(await levelOf("from-before")).toEqual([
      { security_level: "standard" },
    ]);
    await insertAgent("made-after");
    expect(await levelOf("made-after")).toEqual([
      { security_level: "standard" },
    ]);
  });

  test("the three levels are stored; any other value, and none, is refused", async () => {
    for (const level of ["reduced", "standard", "highest"]) {
      await insertAgent(`stored-${level}`, level);
      expect(await levelOf(`stored-${level}`)).toEqual([
        { security_level: level },
      ]);
    }
    for (const level of ["maximum", "Standard", ""]) {
      await expect(insertAgent(`refused-${level}`, level)).rejects.toThrow(
        "agents_security_level_check",
      );
    }
    await expect(
      client.query("UPDATE agents SET security_level = NULL WHERE slug = $1", [
        "made-after",
      ]),
    ).rejects.toThrow("security_level");
    expect(await levelOf("made-after")).toEqual([
      { security_level: "standard" },
    ]);
  });
});
