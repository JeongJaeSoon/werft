import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createLogger, type MemoryLogSink } from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";
import { migrateDatabase } from "./migrate.ts";
import { MIGRATIONS_FOLDER, readBaseline } from "./migration-journal.ts";
import { migrationsWhere } from "./testing/migrations-through.ts";
import { type ReleaseData, restoreRows } from "./testing/release-data.ts";

/**
 * A database the migrations the baseline replaces made is left as it is, and
 * one that is not exactly theirs is refused. The release that had them made
 * the same tables as the baseline, so such a database is the baseline's with
 * their record in place of its own.
 */

const baseline = readBaseline(MIGRATIONS_FOLDER);
/** The baseline alone, without what comes after it. */
let folder: string;

beforeAll(() => {
  folder = migrationsWhere(({ tag }) => tag === baseline.tag);
});

afterAll(() => rmSync(folder, { recursive: true, force: true }));

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("PostgreSQL", () => {
  const databases: TempDatabase[] = [];
  /** As the replaced migrations left it. */
  let old: TempDatabase;

  async function database(template?: TempDatabase): Promise<TempDatabase> {
    const made = await createTempDatabase({
      migrate: false,
      prefix: "baseline",
      ...(template ? { template: template.name } : {}),
    });
    databases.push(made);
    return made;
  }

  async function withPool<T>(
    { url }: TempDatabase,
    use: (pool: Pool) => Promise<T>,
  ): Promise<T> {
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      return await use(pool);
    } finally {
      await pool.end();
    }
  }

  /** The database as pg_dump writes it, without the key it makes up each time. */
  function dump({ url }: TempDatabase): string[] {
    const { status, stdout, stderr } = spawnSync(
      "pg_dump",
      [`--dbname=${url}`],
      { encoding: "utf8", maxBuffer: Number.POSITIVE_INFINITY },
    );
    if (status !== 0) throw new Error(`pg_dump: ${stderr}`);
    return stdout
      .split("\n")
      .filter((line) => !/^\\(?:un)?restrict /.test(line));
  }

  const migrateTo = (
    { url }: TempDatabase,
    sinks: MemoryLogSink[] = [],
    migrationsFolder = folder,
  ) =>
    migrateDatabase(url, { logger: createLogger({ sinks }), migrationsFolder });

  beforeAll(async () => {
    old = await database();
    expect(await migrateTo(old)).toEqual({ applied: 1, total: 1 });
    await withPool(old, async (pool) => {
      await pool.query(`DELETE FROM ${journal}`);
      await pool.query(
        `INSERT INTO ${journal} (hash, created_at)
         SELECT * FROM unnest($1::text[], $2::bigint[])`,
        [
          migrations.map(({ hash }) => hash),
          migrations.map(({ when }) => when),
        ],
      );
    });
  }, 120_000);

  afterAll(async () => {
    for (const made of databases) await made.drop();
  }, 60_000);

  test("a database they made, with rows in it, is left as it is", async () => {
    const used = await database(old);
    const { tables } = JSON.parse(
      readFileSync(
        join(
          import.meta.dir,
          "../../../tests/fixtures/golden/db/release-data.json",
        ),
        "utf8",
      ),
    ) as ReleaseData;
    await withPool(used, (pool) => restoreRows(pool, tables));
    const before = dump(used);
    expect(before.length).toBeGreaterThan(dump(old).length);

    const total = migrations.length;
    expect(await migrateTo(used)).toEqual({ applied: 0, total });
    expect(dump(used)).toEqual(before);
  }, 120_000);

  const { release, migrations } = baseline;
  const [first, second] = migrations;
  const last = migrations.at(-1);
  if (!first || !second || !last) throw new Error("the baseline has no list");
  const journal = `drizzle."__drizzle_migrations"`;
  const goThrough = `upgrade it to ${release} first, then to this version`;
  const restore = "restore a backup of a database that only releases migrated";
  test.each([
    [
      "of an earlier release",
      `DELETE FROM ${journal} WHERE created_at = ${last.when}`,
      `the database is missing migration ${last.tag}, which ${release} has; ${goThrough}`,
    ],
    [
      "with a hole in its record",
      `DELETE FROM ${journal} WHERE created_at = ${second.when}`,
      `the database is missing migration ${second.tag}, which ${release} has; ${goThrough}`,
    ],
    [
      "that ran another file",
      `UPDATE ${journal} SET hash = 'other' WHERE created_at = ${first.when}`,
      `migration ${first.tag} is not the file the database ran (this version ${first.hash.slice(0, 12)}, database other); ${restore}`,
    ],
    [
      "that ran a migration nobody knows",
      `INSERT INTO ${journal} (hash, created_at) VALUES ('stranger', ${first.when + 1})`,
      `the database has a migration of ${first.when + 1} (stranger) that neither ${release} nor this version has; ${restore}`,
    ],
    [
      "with tables and no record",
      "DROP SCHEMA drizzle CASCADE",
      `the database has tables but no record of a migration; ${goThrough}`,
    ],
  ])(
    "a database %s is refused before anything changes",
    async (_, change, problem) => {
      const other = await database(old);
      await withPool(other, (pool) => pool.query(change));
      const before = dump(other);
      await expect(migrateTo(other, [], MIGRATIONS_FOLDER)).rejects.toThrow(
        `Refusing to migrate, nothing was changed: ${problem}`,
      );
      expect(dump(other)).toEqual(before);
    },
    60_000,
  );
});
