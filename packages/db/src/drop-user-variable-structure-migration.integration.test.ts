import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { diffCatalogs, readCatalog } from "./schema-drift.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import {
  dumpRows,
  type Queryable,
  type ReleaseData,
  restoreRows,
} from "./testing/release-data.ts";

/**
 * The migration that drops what user variables left, on a database with rows
 * in every place it touches and the rows a release left in the others: only
 * what it names goes. PostgreSQL where the tests have one, else PGlite.
 */

// By name: db:restack renumbers the migration and not this file.
const TAG =
  readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_drop_user_variable_structure"),
  )?.tag ?? "drop_user_variable_structure";

const RELEASE = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../tests/fixtures/golden/db/release-data.json",
    ),
    "utf8",
  ),
) as ReleaseData;

const workspaceId = randomUUID();
const sessionId = randomUUID();
const keyScopes = [
  `api_key:${randomUUID()}:owner`,
  `api_key:${randomUUID()}:other`,
];
const keptScopes = [
  "",
  `user:${randomUUID()}:owner`,
  // Near the prefix, and not it: "_" is any character to LIKE.
  "api-key:near:owner",
  "user:api_key:owner",
];

type Rows = ReleaseData["tables"];

let db: Queryable;
let close: () => Promise<void>;
const folders: string[] = [];
let rows: { before: Rows; after: Rows };
let catalog: { before: string[]; after: string[] };

const execute = async (sql: string) =>
  (await db.query<Record<string, unknown>>(sql)).rows;

async function open(): Promise<(migrationsFolder: string) => Promise<void>> {
  if (testDatabaseUrl()) {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "drop_user_variables",
    });
    const pool = new Pool({ connectionString: database.url, max: 1 });
    db = pool as Queryable;
    close = async () => {
      await pool.end();
      await database.drop();
    };
    return (migrationsFolder) => migrate(drizzle(pool), { migrationsFolder });
  }
  const client = new PGlite();
  db = client;
  close = () => client.close();
  return (migrationsFolder) =>
    migrate(drizzlePGlite(client), { migrationsFolder });
}

function folder(tag: string, options?: { exclusive: boolean }): string {
  const made = migrationsThrough(tag, options);
  folders.push(made);
  return made;
}

/** Rows in the two tables, the column and each scope of the daily sums. */
async function seed(): Promise<void> {
  // The workspaces, agents and people these rows name are not under test.
  await db.query("SET session_replication_role = replica");
  const variableId = randomUUID();
  await db.query(
    `INSERT INTO env_variables (id, workspace_id, name, kind, value)
     VALUES ($1, $2, 'REGION', 'plain', 'left')`,
    [variableId, workspaceId],
  );
  await db.query(
    "INSERT INTO env_variable_grants (workspace_id, variable_id, agent_id) VALUES ($1, $2, $3)",
    [workspaceId, variableId, randomUUID()],
  );
  await db.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, env_start)
     VALUES ($1, 'owner', 'https://example.invalid/repo.git', 'session/one', $2)`,
    [sessionId, JSON.stringify({ entries: [{ name: "REGION", version: 3 }] })],
  );
  await db.query(
    `INSERT INTO receipts (id, owner_id, operation, target_ref, status)
     VALUES ($1, $2, 'set_env_variable', '{}', 'succeeded')`,
    [randomUUID(), workspaceId],
  );
  for (const scope of [...keyScopes, ...keptScopes]) {
    for (const day of ["2026-12-01", "2026-12-02"]) {
      await db.query(
        `INSERT INTO tool_call_days
           (scope_key, agent_key, day, name, calls, failed, timed, total_ms, max_ms, hist)
         VALUES ($1, '', $2, 'Bash', 1, 0, 0, 0, 0, array_fill(0, ARRAY[161]))`,
        [scope, day],
      );
    }
  }
  await db.query("SET session_replication_role = DEFAULT");
}

beforeAll(async () => {
  const migrateTo = await open();
  await migrateTo(folder(RELEASE.through));
  await restoreRows(db, RELEASE.tables);
  await migrateTo(folder(TAG, { exclusive: true }));
  await seed();
  const before = {
    rows: await dumpRows(db),
    catalog: await readCatalog(execute),
  };
  await migrateTo(folder(TAG));
  rows = { before: before.rows, after: await dumpRows(db) };
  catalog = { before: before.catalog, after: await readCatalog(execute) };
}, 120_000);

afterAll(async () => {
  await close();
  for (const made of folders) rmSync(made, { force: true, recursive: true });
});

test("every row of every other table stays as it was", () => {
  const {
    env_variables: variables,
    env_variable_grants: grants,
    tool_call_days: days,
    sessions,
    ...others
  } = rows.before;
  expect([variables?.length, grants?.length, days?.length]).toEqual([1, 1, 12]);
  const {
    tool_call_days: daysLeft,
    sessions: sessionsLeft,
    ...left
  } = rows.after;
  expect(left).toEqual(others);
  expect(Object.keys(others)).toEqual(
    expect.arrayContaining(["receipts", "events", "turns", "agents"]),
  );

  expect(
    sessions?.find(({ id }) => id === sessionId)?.env_start,
  ).not.toBeNull();
  // jsonb writes the shortest key, the id, first, so both are in its order.
  expect(sessionsLeft).toEqual(
    sessions?.map(({ env_start: _, ...session }) => session),
  );
});

test("of the daily tool call sums, only those of an API key's scope go", () => {
  const scopes = (of: Rows) =>
    (of.tool_call_days ?? []).map((row) => String(row.scope_key)).sort();
  const twice = (names: string[]) => [...names, ...names].sort();
  expect(scopes(rows.before)).toEqual(twice([...keyScopes, ...keptScopes]));
  expect(scopes(rows.after)).toEqual(twice(keptScopes));
});

test("the structure that goes is all user variables', and nothing comes", () => {
  const { migrationsOnly: gone, schemaOnly: added } = diffCatalogs(
    catalog.before,
    catalog.after,
  );
  expect(added).toEqual([]);
  expect(
    gone.filter((line) => !/env_(variable|start)|clear_env_values/.test(line)),
  ).toEqual([]);
  // Each kind the migration names.
  for (const start of [
    "relation env_variables ",
    "relation env_variable_grants ",
    "relation env_variable_versions_seq ",
    "relation sessions_env_start_values_idx ",
    "column sessions.env_start ",
    "function env_start_without_values(",
    "function sessions_clear_env_values(",
    "trigger CREATE TRIGGER sessions_clear_env_values_trg ",
  ]) {
    expect(gone.some((line) => line.startsWith(start))).toBe(true);
  }
  expect(
    catalog.after.filter((line) => /env_(variable|start)/.test(line)),
  ).toEqual([]);
});

test("a run cut short runs again from its first statement", async () => {
  const statements = readFileSync(join(MIGRATIONS_FOLDER, `${TAG}.sql`), "utf8")
    .split("--> statement-breakpoint")
    // PGlite builds and drops no index CONCURRENTLY (migrate.ts).
    .map((sql) =>
      testDatabaseUrl() ? sql : sql.replace("INDEX CONCURRENTLY", "INDEX"),
    );
  for (const statement of statements) await db.query(statement);
  expect(await dumpRows(db)).toEqual(rows.after);
});
