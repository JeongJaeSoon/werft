import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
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
    entry.tag.endsWith("_budget_limits_agent_cost"),
  )?.tag ?? "budget_limits_agent_cost";

let client: PGlite;
let before: string;
const workspaceId = randomUUID();
const empty = randomUUID();
const priced = randomUUID();
const team = randomUUID();

const insertLimit = (
  subject: string,
  subjectId: string,
  costUsd: number | null,
) =>
  client.query(
    `INSERT INTO budget_limits (workspace_id, subject, subject_id, cost_usd, tokens)
     VALUES ($1, $2, $3, $4, 100)`,
    [workspaceId, subject, subjectId, costUsd],
  );

const costs = async () =>
  Object.fromEntries(
    (
      await client.query<{ subject_id: string; cost: number | null }>(
        "SELECT subject_id, cost_usd::float8 AS cost FROM budget_limits",
      )
    ).rows.map((row) => [row.subject_id, row.cost]),
  );

beforeAll(async () => {
  client = new PGlite();
  before = migrationsThrough(TAG, { exclusive: true });
  await migrate(drizzle(client), { migrationsFolder: before });
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws', 'ws')",
    [workspaceId],
  );
  await insertLimit("agent", empty, null);
  await insertLimit("agent", priced, 12.5);
  await insertLimit("team", team, null);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
});

afterAll(async () => {
  await client.close();
  rmSync(before, { recursive: true, force: true });
});

describe("an agent's budget row always has a cost", () => {
  test("an empty cost becomes the 0 it was read as; a set one and a team's row stay", async () => {
    expect(await costs()).toEqual({ [empty]: 0, [priced]: 12.5, [team]: null });
  });

  test("an agent's row with no cost is refused, as an insert and as an update", async () => {
    await expect(insertLimit("agent", randomUUID(), null)).rejects.toThrow(
      "budget_limits_agent_cost_check",
    );
    await expect(
      client.query(
        "UPDATE budget_limits SET cost_usd = NULL WHERE subject_id = $1",
        [priced],
      ),
    ).rejects.toThrow("budget_limits_agent_cost_check");
  });

  test("every statement runs again on a database it already changed", async () => {
    const statements = readFileSync(
      join(MIGRATIONS_FOLDER, `${TAG}.sql`),
      "utf8",
    ).split("--> statement-breakpoint");
    for (const statement of statements) await client.exec(statement);
    expect(await costs()).toEqual({ [empty]: 0, [priced]: 12.5, [team]: null });
  });
});
