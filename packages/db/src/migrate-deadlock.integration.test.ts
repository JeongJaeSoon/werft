import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { Pool, type PoolClient } from "pg";
import {
  applyMigrations,
  migrateDatabase,
  NO_TRANSACTION_MARKER,
  runsOutsideTransaction,
} from "./migrate.ts";
import { expectedMigrations } from "./migration-head.ts";
import { MIGRATIONS_FOLDER, readMigrations } from "./migration-journal.ts";
import { addMigration, migrationsWhere } from "./testing/migrations-through.ts";
import { type ReleaseData, restoreRows } from "./testing/release-data.ts";
import { fillUnusedValues } from "./testing/unused-values.ts";
import { wholeCatalog, wholeRows } from "./testing/whole-database.ts";

const quiet = createLogger({ sinks: [] });
const sqlError = (code: string) =>
  Object.assign(new Error(`SQLSTATE ${code}`), { code });

describe("a deadlock in the packaged migrations, on a release's rows", () => {
  const data = JSON.parse(
    readFileSync(
      join(
        import.meta.dir,
        "../../../tests/fixtures/golden/db/release-data.json",
      ),
      "utf8",
    ),
  ) as ReleaseData;
  const migrations = readMigrations(MIGRATIONS_FOLDER);
  const alone = migrations.filter(({ sql }) => runsOutsideTransaction(sql));

  /**
   * `start` after every migration since the release. With `deadlocks`, each
   * transaction fails once at its COMMIT, and each no-transaction migration
   * once before every one of its statements, starting over each time.
   */
  async function upgraded(start: PGlite, deadlocks: boolean) {
    const db = (await start.clone()) as PGlite;
    const sink = new MemoryLogSink();
    const unmet = new Set(
      alone.flatMap(({ sql }) =>
        sql.map((text) => text.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX")),
      ),
    );
    let refused = false;
    const $client = {
      query: async (text: string, params?: unknown[]) => {
        if (text === "COMMIT") refused = !refused;
        if (deadlocks && (text === "COMMIT" ? refused : unmet.delete(text))) {
          throw sqlError("40P01");
        }
        return db.query(text, params);
      },
    };
    try {
      await applyMigrations({ $client }, migrations, {
        logger: createLogger({ sinks: [sink] }),
        deadlockWaitsMs: Array(200).fill(0),
      });
      if (deadlocks) expect(unmet.size).toBe(0);
      const { rows: journal } = await db.query(
        'SELECT hash, created_at FROM "drizzle"."__drizzle_migrations" ORDER BY id',
      );
      const rows = await wholeRows(db, { times: false });
      return {
        retries: sink.records.length,
        database: {
          journal,
          catalog: await wholeCatalog(db),
          // A time inside a jsonb value is not a column's.
          rows: rows.map((row) =>
            row.replaceAll(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"a time"'),
          ),
        },
      };
    } finally {
      await db.close();
    }
  }

  test("every migration applies once, to the same schema and rows as without one", async () => {
    const start = new PGlite();
    try {
      await applyMigrations(
        { $client: start },
        migrations.filter(({ tag }) => data.migrations.includes(tag)),
      );
      await restoreRows(start, data.tables);
      await fillUnusedValues(start);

      const plain = await upgraded(start, false);
      expect(plain.retries).toBe(0);
      expect((await upgraded(start, true)).database).toEqual(plain.database);
    } finally {
      await start.close();
    }
  }, 120_000);

  test.each(["55P03", "57014", "40001", "42601"])(
    "SQLSTATE %s fails at once",
    async (code) => {
      let tries = 0;
      const $client = {
        query: async (text: string) => {
          if (text === "BEGIN") tries++;
          if (text === migrations[0]?.sql[0]) throw sqlError(code);
          return { rows: [{ found: false }] };
        },
      };
      await expect(
        applyMigrations({ $client }, migrations, { logger: quiet }),
      ).rejects.toThrow(`SQLSTATE ${code}`);
      expect(tries).toBe(1);
    },
  );
});

const integration = testDatabaseUrl() ? describe : describe.skip;

integration("a deadlock with a running server on PostgreSQL", () => {
  const packaged = expectedMigrations().length;
  const databases: TempDatabase[] = [];
  const folders: string[] = [];

  afterEach(async () => {
    for (const database of databases.splice(0)) await database.drop();
    for (const folder of folders.splice(0)) {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 60_000);

  // Both lock agents and then turns. Applying the first twice would fail.
  const MIGRATIONS = {
    "in the transaction": [
      'ALTER TABLE "agents" ADD COLUMN "crossed" integer DEFAULT 1 NOT NULL;--> statement-breakpoint',
      'ALTER TABLE "turns" ADD COLUMN "crossed" integer DEFAULT 1 NOT NULL;',
    ],
    "outside a transaction": [
      NO_TRANSACTION_MARKER,
      'DROP INDEX CONCURRENTLY IF EXISTS "agents_crossed_idx";--> statement-breakpoint',
      'CREATE INDEX CONCURRENTLY "agents_crossed_idx" ON "agents" ("name");--> statement-breakpoint',
      `DO $$ BEGIN
        ALTER TABLE "agents" ADD COLUMN IF NOT EXISTS "crossed" integer DEFAULT 1 NOT NULL;
        ALTER TABLE "turns" ADD COLUMN IF NOT EXISTS "crossed" integer DEFAULT 1 NOT NULL;
      END $$;`,
    ],
  };

  /** A migrated database with a row in it, and one more migration to apply. */
  async function upgrade(sql: readonly string[]) {
    const database = await createTempDatabase({ prefix: "migrate_deadlock" });
    databases.push(database);
    const migrationsFolder = migrationsWhere(() => true);
    folders.push(migrationsFolder);
    addMigration(migrationsFolder, "crossed", sql.join("\n"));
    const pool = new Pool({ connectionString: database.url, max: 3 });
    await pool.query(
      "INSERT INTO workspaces (id, slug, name) VALUES (gen_random_uuid(), 'kept', 'kept')",
    );
    return {
      pool,
      run: (logger = quiet) =>
        migrateDatabase(database.url, {
          logger,
          migrationsFolder,
          deadlockWaitsMs: [100, 100],
        }),
      state: async () => {
        const { rows } = await pool.query(`
          SELECT (SELECT count(*)::int FROM "drizzle"."__drizzle_migrations") AS recorded,
            (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = 'public' AND column_name = 'crossed') AS columns,
            (SELECT count(*)::int FROM workspaces WHERE slug = 'kept') AS kept`);
        return rows[0];
      },
    };
  }

  /**
   * A server's transaction that has read turns. It never looks for a deadlock
   * itself, so the migrate is the one PostgreSQL ends.
   */
  async function server(pool: Pool): Promise<PoolClient> {
    const client = await pool.connect();
    await client.query("SET deadlock_timeout = '60s'");
    await client.query("BEGIN");
    await client.query('SELECT 1 FROM "turns" LIMIT 1');
    return client;
  }

  /**
   * Has each of the next `times` tries of `migrate` meet a server that reads
   * agents once the migrate waits for turns. Returns how the migrate ended
   * and how long each of those reads was blocked.
   */
  async function meeting<T>(
    pool: Pool,
    times: number,
    migrate: () => Promise<T>,
  ) {
    let holder = await server(pool);
    const ended = migrate().then(
      (value) => ({ value, error: undefined }),
      (error: Error) => ({ value: undefined, error }),
    );
    const blockedMs: number[] = [];
    for (let left = times; left > 0; left--) {
      const { rows } = await holder.query("SELECT pg_backend_pid() AS pid");
      const waiting = async () =>
        (
          await pool.query(
            "SELECT 1 FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
            [rows[0].pid],
          )
        ).rows.length > 0;
      while (!(await waiting())) await Bun.sleep(10);
      const asked = performance.now();
      await holder.query('SELECT 1 FROM "agents" LIMIT 1');
      blockedMs.push(Math.round(performance.now() - asked));
      // The next server reads turns before this one lets go of agents, so the
      // next try cannot pass between the two.
      const next = left > 1 ? await server(pool) : undefined;
      await holder.query("COMMIT");
      holder.release(true);
      if (next) holder = next;
    }
    return { ...(await ended), blockedMs };
  }

  // PostgreSQL looks for a deadlock after 1 second. A server gives a statement
  // 10 seconds, so one that the migrate blocks for this long still finishes.
  const BLOCKED_MS = 3_000;

  for (const [where, sql] of Object.entries(MIGRATIONS)) {
    test(`${where}: the migrate goes on after the server and applies it once`, async () => {
      const { pool, run, state } = await upgrade(sql);
      const sink = new MemoryLogSink();
      try {
        const { value, blockedMs } = await meeting(pool, 2, () =>
          run(createLogger({ sinks: [sink] })),
        );
        expect(value).toEqual({ applied: 1, total: packaged + 1 });
        expect(
          sink.records.map(({ message, fields }) => [message, fields?.tries]),
        ).toEqual([
          ["db.migrate.deadlock", 1],
          ["db.migrate.deadlock", 2],
          ["db.migrate.applied", undefined],
        ]);
        expect(Math.max(...blockedMs)).toBeLessThan(BLOCKED_MS);
        expect(await state()).toEqual({
          recorded: packaged + 1,
          columns: 2,
          kept: 1,
        });
      } finally {
        await pool.end();
      }
    }, 60_000);

    test(`${where}: after the last try it says what to do, and the next run finishes`, async () => {
      const { pool, run, state } = await upgrade(sql);
      try {
        const { error } = await meeting(pool, 3, run);
        expect(error?.message).toContain("a deadlock 3 times in a row");
        expect(error?.message).toContain("No data was lost");
        expect(error?.message).toContain("Run the same command again");
        expect(await state()).toEqual({
          recorded: packaged,
          columns: 0,
          kept: 1,
        });

        expect(await run()).toEqual({ applied: 1, total: packaged + 1 });
        expect(await state()).toEqual({
          recorded: packaged + 1,
          columns: 2,
          kept: 1,
        });
      } finally {
        await pool.end();
      }
    }, 60_000);
  }
});
