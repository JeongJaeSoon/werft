import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createLogger, type MemoryLogSink } from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePGlite } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { applyMigrations, migrate, migrateDatabase } from "./migrate.ts";
import {
  MIGRATIONS_FOLDER,
  type Migration,
  readBaseline,
} from "./migration-journal.ts";
import { migrationsWhere } from "./testing/migrations-through.ts";
import { type ReleaseData, restoreRows } from "./testing/release-data.ts";
import { replacedMigrations } from "./testing/replaced-migrations.ts";
import { wholeCatalog, wholeRows } from "./testing/whole-database.ts";

/**
 * The baseline and the migrations it replaces make the same database, and a
 * database those made is left as it is. The replaced files are read from
 * the release that has them.
 */

const baseline = readBaseline(MIGRATIONS_FOLDER);
let replaced: Migration[];
/** The baseline alone: what comes after it is no part of the comparison. */
let folder: string;

beforeAll(() => {
  replaced = replacedMigrations();
  folder = migrationsWhere(({ tag }) => tag === baseline.tag);
}, 60_000);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("PGlite: the baseline makes what the migrations it replaces made", async () => {
  const [old, fresh] = [new PGlite(), new PGlite()];
  try {
    await applyMigrations(drizzlePGlite(old), replaced);
    await migrate(drizzlePGlite(fresh), { migrationsFolder: folder });
    expect(await wholeCatalog(fresh)).toEqual(await wholeCatalog(old));
    expect(await wholeRows(fresh, { times: false })).toEqual(
      await wholeRows(old, { times: false }),
    );
  } finally {
    await Promise.all([old.close(), fresh.close()]);
  }
}, 120_000);

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("PostgreSQL", () => {
  const databases: TempDatabase[] = [];
  /** Made by the replaced migrations, with a release's rows. */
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
  function dump({ url }: TempDatabase, ...options: string[]): string[] {
    const { status, stdout, stderr } = spawnSync(
      "pg_dump",
      [...options, `--dbname=${url}`],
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
    await withPool(old, (pool) => applyMigrations(drizzle(pool), replaced));
  }, 120_000);

  afterAll(async () => {
    for (const made of databases) await made.drop();
  }, 60_000);

  test("the baseline makes what the migrations it replaces made", async () => {
    const fresh = await database();
    expect(await migrateTo(fresh)).toEqual({ applied: 1, total: 1 });
    const read = (from: TempDatabase) =>
      withPool(from, async (pool) => ({
        catalog: await wholeCatalog(pool),
        rows: await wholeRows(pool, { times: false }),
      }));
    const [one, other] = [await read(fresh), await read(old)];
    expect(one.catalog).toEqual(other.catalog);
    expect(one.rows).toEqual(other.rows);
    expect(dump(fresh, "--schema-only")).toEqual(dump(old, "--schema-only"));
  }, 120_000);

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

    const total = replaced.length;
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
