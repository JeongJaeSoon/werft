import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import {
  createLogger,
  MemoryLogSink,
  setLogIdentity,
} from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool } from "pg";
import {
  COMPOSE_DEFAULT_OWNER_PASSWORD,
  main,
  migrateDatabase,
  NO_TRANSACTION_MARKER,
} from "./migrate.ts";
import { expectedMigrations } from "./migration-head.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;
const packaged = expectedMigrations().length;
const quiet = createLogger({ sinks: [] });

const CONCURRENT_INDEX = [
  NO_TRANSACTION_MARKER,
  'DROP INDEX CONCURRENTLY IF EXISTS "turns_status_test_idx";--> statement-breakpoint',
  'CREATE INDEX CONCURRENTLY "turns_status_test_idx" ON "turns" ("status");',
].join("\n");

integration("migrateDatabase on PostgreSQL", () => {
  const databases: TempDatabase[] = [];
  const folders: string[] = [];

  afterEach(async () => {
    for (const database of databases.splice(0)) await database.drop();
    for (const folder of folders.splice(0)) {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  async function emptyDatabase(): Promise<string> {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "migrate_it",
    });
    databases.push(database);
    return database.url;
  }

  /** The packaged folder plus one migration after its newest. */
  function folderWith(name: string, sql: string): string {
    const folder = migrationsWhere(() => true);
    folders.push(folder);
    addMigration(folder, name, sql);
    return folder;
  }

  async function rowsOf<T extends object>(url: string, sql: string) {
    const pool = new Pool({ connectionString: url, max: 1 });
    try {
      return (await pool.query<T>(sql)).rows;
    } finally {
      await pool.end();
    }
  }

  const indexIsValid = async (url: string) =>
    (
      await rowsOf<{ indisvalid: boolean }>(
        url,
        "SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('turns_status_test_idx')",
      )
    )[0]?.indisvalid;

  const recorded = (url: string) =>
    rowsOf<{ rows: number; hashes: number }>(
      url,
      'SELECT count(*)::int AS rows, count(DISTINCT hash)::int AS hashes FROM "drizzle"."__drizzle_migrations"',
    );

  test("db:migrate notes a database it found empty, and the next run takes the note away", async () => {
    const url = await emptyDatabase();
    const noted = async () =>
      (
        await rowsOf(
          url,
          "SELECT 1 FROM installation_config WHERE key = 'fresh_database'",
        )
      ).length;
    try {
      await main({ DATABASE_URL: url });
      expect(await noted()).toBe(1);
      await main({ DATABASE_URL: url });
      expect(await noted()).toBe(0);
    } finally {
      setLogIdentity(undefined);
    }
  }, 60_000);

  test("an installation on the default owner password changes it in the database first, then in the setting, and keeps its data", async () => {
    const database = await createTempDatabase({
      migrate: false,
      prefix: "owner_password",
    });
    const owner = `owner_${randomBytes(6).toString("hex")}`;
    const admin = new Pool({ connectionString: database.url, max: 1 });
    // Compose's owner is the superuser; ALTER ROLE is what \password sends.
    const setPassword = (verb: "CREATE" | "ALTER", password: string) =>
      admin.query(
        `${verb} ROLE ${owner} WITH LOGIN SUPERUSER PASSWORD '${password}'`,
      );
    const start = (password: string, profile = "") => {
      const url = new URL(database.url);
      url.username = owner;
      url.password = password;
      return main({
        DATABASE_URL: url.toString(),
        POSTGRES_APP_PASSWORD: randomBytes(16).toString("hex"),
        INSTALLATION_PROFILE: profile,
      });
    };
    const tables = async () => {
      const { rows } = await admin.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema IN ('public', 'drizzle')",
      );
      return rows[0]?.count;
    };
    const own = randomBytes(16).toString("hex");
    try {
      await setPassword("CREATE", COMPOSE_DEFAULT_OWNER_PASSWORD);
      const before = await tables();
      await expect(start(COMPOSE_DEFAULT_OWNER_PASSWORD)).rejects.toThrow(
        "Refusing to migrate, nothing was changed",
      );
      expect(await tables()).toBe(before);

      // Data from when it ran on the default.
      await start(COMPOSE_DEFAULT_OWNER_PASSWORD, "test");
      await admin.query(
        "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'kept', 'kept')",
        [randomUUID()],
      );

      // The setting alone: the database still has the old one.
      await expect(start(own)).rejects.toThrow("password authentication");

      await setPassword("ALTER", own);
      await start(own);
      const { rows } = await admin.query(
        "SELECT 1 FROM workspaces WHERE slug = 'kept'",
      );
      expect(rows).toHaveLength(1);
    } finally {
      setLogIdentity(undefined);
      await admin
        .query(`REASSIGN OWNED BY ${owner} TO CURRENT_USER`)
        .catch(() => {});
      await admin.query(`DROP ROLE IF EXISTS ${owner}`).catch(() => {});
      await admin.end();
      await database.drop();
    }
  }, 120_000);

  test("applies every migration to an empty database, logs what one says, and does nothing on a rerun", async () => {
    const url = await emptyDatabase();
    const sink = new MemoryLogSink();
    const options = {
      logger: createLogger({ sinks: [sink] }),
      migrationsFolder: folderWith(
        "notice",
        "DO $$ BEGIN RAISE NOTICE 'filled % rows', 0; END $$;",
      ),
    };
    const total = packaged + 1;
    expect(await migrateDatabase(url, options)).toEqual({
      applied: total,
      total,
    });
    expect(await migrateDatabase(url, options)).toEqual({ applied: 0, total });
    // The server's own notices are not in the log.
    expect(
      sink.records.map(({ message, fields }) => [message, fields?.notice]),
    ).toEqual([
      ["db.migrate.notice", "filled 0 rows"],
      ["db.migrate.applied", undefined],
      ["db.migrate.noop", undefined],
    ]);
  }, 60_000);

  test("a no-transaction migration builds its index concurrently after the ones before it commit", async () => {
    const url = await emptyDatabase();
    const options = {
      logger: quiet,
      migrationsFolder: folderWith("concurrent_index", CONCURRENT_INDEX),
    };
    const total = packaged + 1;
    expect(await migrateDatabase(url, options)).toEqual({
      applied: total,
      total,
    });
    expect(await indexIsValid(url)).toBe(true);
    expect(await migrateDatabase(url, options)).toEqual({ applied: 0, total });
  }, 60_000);

  test("two migrators started together apply each migration once", async () => {
    const url = await emptyDatabase();
    const options = {
      logger: quiet,
      migrationsFolder: folderWith("concurrent_index", CONCURRENT_INDEX),
    };
    const total = packaged + 1;
    const runs = await Promise.all([
      migrateDatabase(url, options),
      migrateDatabase(url, options),
    ]);
    expect(runs.map(({ applied }) => applied).sort((a, b) => a - b)).toEqual([
      0,
      total,
    ]);
    expect(await recorded(url)).toEqual([{ rows: total, hashes: total }]);
    expect(await indexIsValid(url)).toBe(true);
  }, 60_000);

  test("a no-transaction migration that fails part way stays pending and applies on the next run", async () => {
    const url = await emptyDatabase();
    const failing = folderWith(
      "concurrent_index",
      `${CONCURRENT_INDEX}--> statement-breakpoint\nSELECT 1 / 0;`,
    );
    await expect(
      migrateDatabase(url, { logger: quiet, migrationsFolder: failing }),
    ).rejects.toThrow("division by zero");
    // The ones before it committed; the index statements that ran stay,
    // without a row for their migration.
    expect(await recorded(url)).toEqual([{ rows: packaged, hashes: packaged }]);
    expect(await indexIsValid(url)).toBe(true);

    expect(
      await migrateDatabase(url, {
        logger: quiet,
        migrationsFolder: folderWith("concurrent_index", CONCURRENT_INDEX),
      }),
    ).toEqual({ applied: 1, total: packaged + 1 });
    expect(await indexIsValid(url)).toBe(true);
  }, 60_000);
});
