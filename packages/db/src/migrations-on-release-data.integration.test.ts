import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";
import { migrateDatabase, runsOutsideTransaction } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { migrationsThrough } from "./testing/migrations-through.ts";
import {
  type ReleaseData,
  restoreRows,
  rowCounts,
} from "./testing/release-data.ts";

/**
 * The migrations since the last release, applied to the rows a database of
 * that release holds (tests/fixtures/golden/db/release-data.json, written by
 * packages/db/scripts/make-release-dump.ts): no table loses a row, a second
 * run applies nothing, and a migration cut off halfway leaves a database the
 * next run still finishes. An empty database shows none of this: a backfill
 * or a new constraint meets the old rows only here.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;
const data = JSON.parse(
  readFileSync(
    join(
      import.meta.dir,
      "../../../tests/fixtures/golden/db/release-data.json",
    ),
    "utf8",
  ),
) as ReleaseData;

/**
 * Tables a migration since the release empties or drops on purpose, and why.
 * A table missing after the migrations counts as emptied.
 */
const EMPTIED_ON_PURPOSE: Record<string, string> = {};

const quiet = { logger: createLogger({ sinks: [] }) };

integration(`migrations since ${data.release} on its rows`, () => {
  const databases: TempDatabase[] = [];
  let release = "";

  /** A database migrated through the release, holding its rows. */
  async function atRelease(): Promise<{ url: string; pool: Pool }> {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "release_data",
    });
    databases.push(database);
    await migrateDatabase(database.url, {
      ...quiet,
      migrationsFolder: release,
    });
    const pool = new Pool({ connectionString: database.url, max: 1 });
    await restoreRows(pool, data.tables);
    return { url: database.url, pool };
  }

  /** The tables that hold fewer rows than before, unless emptied on purpose. */
  function lost(
    before: Record<string, number>,
    after: Record<string, number>,
  ): string[] {
    return Object.entries(before)
      .filter(([table, count]) => (after[table] ?? 0) < count)
      .filter(([table]) => !(table in EMPTIED_ON_PURPOSE))
      .map(([table, count]) => `${table}: ${count} -> ${after[table] ?? 0}`);
  }

  beforeAll(() => {
    release = migrationsThrough(data.through);
  });

  afterAll(async () => {
    for (const database of databases) await database.drop();
    rmSync(release, { recursive: true, force: true });
  }, 60_000);

  test("the fixture is a release's rows, before every migration since", () => {
    const tags = readJournal(MIGRATIONS_FOLDER).map(({ tag }) => tag);
    expect(tags).toContain(data.through);
    expect(Object.keys(data.tables)).toEqual(
      expect.arrayContaining(["sessions", "turns", "events", "agents"]),
    );
  });

  test("keeps every row, and a second run applies nothing", async () => {
    const { url, pool } = await atRelease();
    try {
      const before = await rowCounts(pool);
      expect(before.sessions).toBe(data.tables.sessions?.length);

      const first = await migrateDatabase(url, quiet);
      const after = await rowCounts(pool);
      expect(first.applied).toBeGreaterThan(0);
      expect(lost(before, after)).toEqual([]);

      const second = await migrateDatabase(url, quiet);
      expect(second.applied).toBe(0);
      expect(second.total).toBe(first.total);
      expect(await rowCounts(pool)).toEqual(after);
    } finally {
      await pool.end();
    }
  }, 300_000);

  test("a migration cut off halfway is rolled back, and the next run finishes on the same rows", async () => {
    const journal = readJournal(MIGRATIONS_FOLDER);
    const since = journal.slice(
      journal.findIndex(({ tag }) => tag === data.through) + 1,
    );
    const statementsOf = (tag: string) =>
      readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8")
        .split("--> statement-breakpoint")
        .map((statement) => statement.trim())
        .filter(Boolean);
    // The middle one that runs in a transaction, as a crash would leave it.
    const cut = since
      .slice(Math.floor(since.length / 2))
      .find(({ tag }) => !runsOutsideTransaction(statementsOf(tag)));
    if (!cut) throw new Error("no transactional migration since the release");
    const { url, pool } = await atRelease();
    const halfway = migrationsThrough(cut.tag, { exclusive: true });
    try {
      const before = await rowCounts(pool);
      await migrateDatabase(url, { ...quiet, migrationsFolder: halfway });

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const statements = statementsOf(cut.tag);
        for (const statement of statements.slice(
          0,
          Math.max(1, Math.ceil(statements.length / 2)),
        )) {
          await client.query(statement);
        }
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }

      const finished = await migrateDatabase(url, quiet);
      expect(finished.total).toBe(journal.length);
      expect(lost(before, await rowCounts(pool))).toEqual([]);
    } finally {
      rmSync(halfway, { recursive: true, force: true });
      await pool.end();
    }
  }, 300_000);
});
