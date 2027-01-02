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
import { diffCatalogs, readCatalog } from "./schema-drift.ts";
import { migrationsWhere } from "./testing/migrations-through.ts";
import {
  type ReleaseData,
  restoreRows,
  rowCounts,
} from "./testing/release-data.ts";
import {
  DROPPED_TABLES,
  fillUnusedValues,
  KEPT_PLACES,
  keptValuesSql,
} from "./testing/unused-values.ts";
import {
  ROLE_MIGRATIONS,
  UPGRADE_GUIDES,
  wayBackFromRoles,
} from "./testing/way-back.ts";

/**
 * The migrations since the last release, applied to the rows a database of
 * that release holds (tests/fixtures/golden/db/release-data.json, written by
 * packages/db/scripts/make-release-dump.ts): no table loses a row, the schema
 * ends as an empty database's does, a second run applies nothing, and a
 * migration cut off halfway leaves a database the next run still finishes.
 * An empty database shows none of this: a backfill or a new constraint meets
 * the old rows only here.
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
const EMPTIED_ON_PURPOSE: Record<string, string> = {
  setup_links: "a link was issued for the owner it would make",
  agent_api_connections: "every agent uses the workspace's connections",
  ...Object.fromEntries(
    DROPPED_TABLES.map((table) => [table, "nothing used it any more"]),
  ),
};

const quiet = { logger: createLogger({ sinks: [] }) };

const journal = readJournal(MIGRATIONS_FOLDER);
const shipped = ({ tag }: { tag: string }) => data.migrations.includes(tag);
const since = journal.filter((entry) => !shipped(entry));
const statementsOf = (tag: string) =>
  readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter(Boolean);
// The middle one that runs in a transaction; none right after a release.
const cut = since
  .slice(Math.floor(since.length / 2))
  .find(({ tag }) => !runsOutsideTransaction(statementsOf(tag)));

integration(`migrations since ${data.release} on its rows`, () => {
  const databases: TempDatabase[] = [];
  let release = "";

  async function migrated(
    migrationsFolder: string,
  ): Promise<{ url: string; pool: Pool }> {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "release_data",
    });
    databases.push(database);
    await migrateDatabase(database.url, { ...quiet, migrationsFolder });
    const pool = new Pool({ connectionString: database.url, max: 1 });
    return { url: database.url, pool };
  }

  /**
   * A database migrated by the release, holding its rows and a value in every
   * table and column a migration since drops for good.
   */
  async function atRelease(): Promise<{ url: string; pool: Pool }> {
    const database = await migrated(release);
    await restoreRows(database.pool, data.tables);
    await fillUnusedValues(database.pool);
    return database;
  }

  const catalog = (pool: Pool) =>
    readCatalog(
      async (sql) => (await pool.query<Record<string, unknown>>(sql)).rows,
    );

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
    release = migrationsWhere(shipped);
  });

  afterAll(async () => {
    for (const database of databases) await database.drop();
    rmSync(release, { recursive: true, force: true });
  }, 60_000);

  test("the fixture is a release's rows, before every migration since", () => {
    expect(journal.filter(shipped).map(({ tag }) => tag)).toEqual(
      data.migrations,
    );
    expect(Object.keys(data.tables)).toEqual(
      expect.arrayContaining(["sessions", "turns", "events", "agents"]),
    );
  });

  test("keeps every row and ends at an empty database's schema, and a second run applies nothing", async () => {
    const [{ url, pool }, empty] = await Promise.all([
      atRelease(),
      migrated(MIGRATIONS_FOLDER),
    ]);
    try {
      const before = await rowCounts(pool);
      expect(before.sessions).toBe(data.tables.sessions?.length);
      expect(DROPPED_TABLES.filter((table) => !before[table])).toEqual([]);
      for (const guide of UPGRADE_GUIDES) {
        const { count, takeOut, findOwn } = keptValuesSql(guide);
        for (const sql of [count, takeOut]) {
          const { rows } = await pool.query<{ place: string }>(sql);
          expect(rows.map(({ place }) => place).sort()).toEqual(KEPT_PLACES);
        }
        expect((await pool.query(findOwn)).rows).toEqual([]);
      }

      const first = await migrateDatabase(url, quiet);
      const after = await rowCounts(pool);
      expect(first.applied).toBe(since.length);
      expect(lost(before, after)).toEqual([]);
      expect(
        diffCatalogs(await catalog(pool), await catalog(empty.pool)),
      ).toEqual({ migrationsOnly: [], schemaOnly: [] });

      const second = await migrateDatabase(url, quiet);
      expect(second.applied).toBe(0);
      expect(second.total).toBe(first.total);
      expect(await rowCounts(pool)).toEqual(after);
    } finally {
      await pool.end();
      await empty.pool.end();
    }
  }, 300_000);

  if (cut) {
    test("a migration cut off halfway, as by a crash, is rolled back, and the next run finishes on the same rows", async () => {
      const { url, pool } = await atRelease();
      const halfway = migrationsWhere(
        (entry) => shipped(entry) || entry.idx < cut.idx,
      );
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
  }

  test("the guide's SQL goes back to the roles of before, and the next upgrade gives the same rows again", async () => {
    const { url, pool } = await atRelease();
    const folder = migrationsWhere(
      ({ tag }) => !ROLE_MIGRATIONS.some((name) => tag.endsWith(name)),
    );
    const previous = await migrated(folder);
    const roles = async () => ({
      workspace: await pool
        .query(
          "SELECT user_id, role FROM memberships ORDER BY workspace_id, user_id",
        )
        .then(({ rows }) => rows),
      teams: await pool
        .query(
          "SELECT team_id, user_id, role FROM member_team_members ORDER BY id",
        )
        .then(({ rows }) => rows),
      agents: await pool
        .query(
          "SELECT agent_id, user_id FROM agent_admins ORDER BY agent_id, user_id",
        )
        .then(({ rows }) => rows),
    });
    try {
      await migrateDatabase(url, quiet);
      const up = await roles();
      expect(new Set(up.workspace.map(({ role }) => role))).toEqual(
        new Set(["owner", "member"]),
      );

      await pool.query(wayBackFromRoles());
      expect(
        diffCatalogs(await catalog(pool), await catalog(previous.pool)),
      ).toEqual({ migrationsOnly: [], schemaOnly: [] });
      const back = await roles();
      expect(back.workspace).toEqual(
        up.workspace.map((row) => ({
          ...row,
          role: row.role === "owner" ? "admin" : row.role,
        })),
      );
      expect(back.teams).toEqual(
        up.teams.map((row) => ({
          ...row,
          role: row.role === "manager" ? "lead" : row.role,
        })),
      );

      expect((await migrateDatabase(url, quiet)).applied).toBe(
        ROLE_MIGRATIONS.length,
      );
      expect(await roles()).toEqual(up);
    } finally {
      rmSync(folder, { recursive: true, force: true });
      await previous.pool.end();
      await pool.end();
    }
  }, 300_000);
});
