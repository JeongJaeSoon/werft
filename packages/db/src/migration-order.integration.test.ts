import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  createLogger,
  MemoryLogSink,
  type StructuredLogger,
} from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";
import { migrateDatabase } from "./migrate.ts";
import { migrationFolderProblems } from "./migration-folder.ts";
import { MIGRATIONS_FOLDER, readJournal } from "./migration-journal.ts";
import { diffCatalogs, readCatalog } from "./schema-drift.ts";
import {
  mergedOrderProblems,
  rowOrderProblems,
} from "./testing/migration-order.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";

/**
 * Two branches that each add a migration merge without a conflict, so a
 * database that followed main runs them in the order they were merged and an
 * empty one by their times. Both have to end at the same schema.
 */

const integration = testDatabaseUrl() ? describe : describe.skip;
const folders: string[] = [];
const databases: TempDatabase[] = [];
const quiet = createLogger({ sinks: [] });

afterEach(async () => {
  for (const database of databases.splice(0)) await database.drop();
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
}, 60_000);

const only = (...args: Parameters<typeof migrationsWhere>) => {
  const folder = migrationsWhere(...args);
  folders.push(folder);
  return folder;
};

async function emptyDatabase(): Promise<string> {
  const database = await createTempDatabase({
    migrate: false,
    prefix: "migration_order",
  });
  databases.push(database);
  return database.url;
}

const migrateTo = (
  url: string,
  migrationsFolder: string,
  logger: StructuredLogger = quiet,
) => migrateDatabase(url, { logger, migrationsFolder });

async function query(url: string, sql: string) {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    return (await pool.query<Record<string, unknown>>(sql)).rows;
  } finally {
    await pool.end();
  }
}

/** The schema of an empty database taken to each folder's migrations in turn. */
async function schemaAfter(...steps: string[]): Promise<string[]> {
  const url = await emptyDatabase();
  for (const folder of steps) await migrateTo(url, folder);
  return readCatalog((sql) => query(url, sql));
}

const SAME = { migrationsOnly: [], schemaOnly: [] };

const root = join(import.meta.dir, "../../..");
function git(...args: string[]): string {
  const run = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args[0]}: ${run.stderr}`);
  return run.stdout.trim();
}
const migrationsAt = (ref: string) =>
  new Set(
    git("ls-tree", "--name-only", `${ref}:packages/db/migrations`)
      .split("\n")
      .map((file) => file.replace(/\.sql$/, "")),
  );

/**
 * Pairs of migrations that came into main without having been tested together
 * and that somebody has read together since, `"<later> after <earlier>"`, and
 * why the rows are right now.
 */
const READ_TOGETHER: Record<string, string> = {};

integration("the migrations main does not have yet", () => {
  // CI names main. For a pull request it is the main of now, with the branch's
  // own head, and the checkout is the two merged. For a push to main it is the
  // last release, with every commit since that added a migration.
  const { env } = process;
  const onMain = migrationsAt(
    env.MIGRATION_ORDER_MAIN || git("merge-base", "HEAD", "origin/main"),
  );
  const changes = (env.MIGRATION_ORDER_MERGED ?? "")
    .split(" ")
    .filter(Boolean)
    .map((change) => {
      const [commit, head] = change.split(":");
      return {
        before: migrationsAt(`${commit}^1`),
        after: migrationsAt(`${commit}`),
        head: migrationsAt(`${head}`),
      };
    });

  test("the folder is sound, and nobody writes rows in an order nobody read", () => {
    expect(migrationFolderProblems(MIGRATIONS_FOLDER)).toEqual([]);
    const migrations = readJournal(MIGRATIONS_FOLDER).map(({ tag, when }) => ({
      tag,
      when,
      sql: readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), "utf8"),
    }));
    const branch = env.MIGRATION_ORDER_BRANCH;
    expect([
      ...(branch
        ? rowOrderProblems(migrations, onMain, migrationsAt(branch))
        : []),
      ...mergedOrderProblems(migrations, changes, READ_TOGETHER),
    ]).toEqual([]);
    const known = new Set(migrations.map(({ tag }) => tag));
    expect(
      Object.keys(READ_TOGETHER).filter(
        (pair) => !pair.split(" after ").every((tag) => known.has(tag)),
      ),
    ).toEqual([]);
  });

  test("end at the same schema on a database that ran main's first as on an empty one", async () => {
    const mains = [onMain, ...changes.map(({ after }) => after)].map((tags) =>
      only(({ tag }) => tags.has(tag)),
    );
    const [empty, followed] = await Promise.all([
      schemaAfter(MIGRATIONS_FOLDER),
      schemaAfter(...mains, MIGRATIONS_FOLDER),
    ]);
    expect(diffCatalogs(followed, empty)).toEqual(SAME);
  }, 180_000);
});

integration("two migrations merged in the other order than their times", () => {
  /** The first numbered migration, then `sql` by the times given. */
  const folderWith = (sql: Record<string, string>) => {
    const folder = only(({ idx }) => idx === 0);
    for (const [time, statement] of Object.entries(sql)) {
      addMigration(folder, "change", statement, time);
    }
    return folder;
  };
  const EARLIER = "20270101000000";
  const LATER = "20270102000000";
  const bothWays = async (earlier: string, later: string) => {
    const both = folderWith({ [EARLIER]: earlier, [LATER]: later });
    const empty = await schemaAfter(both);
    const followed = await schemaAfter(folderWith({ [LATER]: later }), both);
    return diffCatalogs(followed, empty);
  };

  test("changes that do not meet end at one schema", async () => {
    expect(
      await bothWays(
        `ALTER TABLE sessions ADD COLUMN one text;`,
        `ALTER TABLE sessions ADD COLUMN two text;`,
      ),
    ).toEqual(SAME);
  }, 60_000);

  test("two lists for one CHECK are caught", async () => {
    const values = (list: string) =>
      `ALTER TABLE sessions DROP CONSTRAINT IF EXISTS kind;--> statement-breakpoint
       ALTER TABLE sessions ADD CONSTRAINT kind CHECK (branch IN (${list}));`;
    expect(await bothWays(values(`'a', 'b'`), values(`'a', 'c'`))).toEqual({
      migrationsOnly: [expect.stringContaining("'b'")],
      schemaOnly: [expect.stringContaining("'c'")],
    });
  }, 60_000);

  test("a change to a column the other drops is caught", async () => {
    await expect(
      bothWays(
        `CREATE INDEX sessions_branch ON sessions (branch);`,
        `ALTER TABLE sessions DROP COLUMN branch;`,
      ),
    ).rejects.toThrow('column "branch" does not exist');
  }, 60_000);

  test("the late one is applied, once, and nothing else runs again", async () => {
    const url = await emptyDatabase();
    const later = { [LATER]: "CREATE TABLE later (id int);" };
    await migrateTo(url, folderWith(later));
    const both = folderWith({
      ...later,
      [EARLIER]: "CREATE TABLE earlier (id int);",
    });
    expect(await migrateTo(url, both)).toMatchObject({ applied: 1, total: 3 });
    expect(await migrateTo(url, both)).toMatchObject({ applied: 0, total: 3 });
    expect(
      await query(url, "SELECT to_regclass('earlier') IS NOT NULL AS made"),
    ).toEqual([{ made: true }]);
  }, 60_000);
});

integration("a database another version left", () => {
  const LAST_IN_V0_6_19 = "0725_judgment_unread_replies";
  const numbered = readJournal(MIGRATIONS_FOLDER).filter(({ tag }) =>
    /^\d{4}_/.test(tag),
  );

  test("from v0.6.19 or from the middle of main it ends where an empty one does", async () => {
    const last = numbered.find(({ tag }) => tag === LAST_IN_V0_6_19);
    if (!last) throw new Error(`no migration ${LAST_IN_V0_6_19}`);
    const release = only(({ idx }) => idx <= last.idx);
    const merged = "ALTER TABLE sessions ADD COLUMN merged_first text;";
    const middle = only(() => true);
    addMigration(middle, "merged_first", merged, "20980102000000");
    const now = only(() => true);
    addMigration(now, "merged_first", merged, "20980102000000");
    addMigration(
      now,
      "made_first",
      "CREATE TABLE made_first (id int);",
      "20980101000000",
    );
    const [empty, fromRelease, fromMiddle] = await Promise.all([
      schemaAfter(now),
      schemaAfter(release, now),
      schemaAfter(release, middle, now),
    ]);
    expect(diffCatalogs(fromRelease, empty)).toEqual(SAME);
    expect(diffCatalogs(fromMiddle, empty)).toEqual(SAME);
  }, 180_000);

  test("an older build leaves a newer one's migrations alone, and the newer goes on", async () => {
    const older = only(({ idx }) => idx < 2);
    const newer = only(({ idx }) => idx < 2);
    addMigration(newer, "newer", "CREATE TABLE newer (id int);");
    const url = await emptyDatabase();
    await migrateTo(url, newer);

    const sink = new MemoryLogSink();
    const rolledBack = await migrateTo(
      url,
      older,
      createLogger({ sinks: [sink] }),
    );
    expect(rolledBack).toMatchObject({ applied: 0, total: 3 });
    expect(
      sink.records.map(({ message, fields }) => [message, fields?.migrations]),
    ).toEqual([
      ["db.migrate.newer_database", 1],
      ["db.migrate.noop", undefined],
    ]);
    expect(await migrateTo(url, newer)).toMatchObject({ applied: 0, total: 3 });
  }, 60_000);

  test.each([
    [
      "a hole in the numbered migrations",
      `DELETE FROM drizzle.__drizzle_migrations WHERE created_at = ${numbered[1]?.when}`,
      `the database is missing migration ${numbered[1]?.tag}, though it has later ones`,
    ],
    [
      "another file under a migration's time",
      `UPDATE drizzle.__drizzle_migrations SET hash = 'other' WHERE created_at = ${numbered[1]?.when}`,
      `migration ${numbered[1]?.tag} is not the file the database ran`,
    ],
  ])(
    "%s stops it before anything runs",
    async (_, change, problem) => {
      const url = await emptyDatabase();
      await migrateTo(
        url,
        only(({ idx }) => idx < 3),
      );
      await query(url, change);
      const next = only(({ idx }) => idx < 3);
      addMigration(next, "pending", "CREATE TABLE pending (id int);");
      await expect(migrateTo(url, next)).rejects.toThrow(
        `Refusing to migrate, nothing was changed: ${problem}`,
      );
      expect(
        await query(url, "SELECT to_regclass('pending') IS NULL AS untouched"),
      ).toEqual([{ untouched: true }]);
    },
    60_000,
  );
});
