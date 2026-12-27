import {
  createLogger,
  imageVersion,
  type StructuredLogger,
  setLogIdentity,
  startProcess,
} from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import {
  type AppliedMigration,
  appliedMigrationsProblem,
  MIGRATIONS_FOLDER,
  type Migration,
  readMigrations,
} from "./migration-journal.ts";
import {
  connectionPassword,
  createEnforcedPool,
  type PoolTimeouts,
} from "./pool.ts";
import * as schema from "./schema.ts";
import { noteFreshDatabase } from "./sessions/fresh-database.ts";

/**
 * The `service` of the migrate step's lines. app-role.ts holds the same
 * name: compose mounts that file from the checkout over the image's own, so
 * a rollback pairs this file with an app-role.ts that may not export it.
 */
export const MIGRATE_SERVICE = "werft-migrate";

// Pending migrations are applied in one transaction, where CREATE INDEX
// CONCURRENTLY is refused. A migration whose first line is this
// marker runs alone, each statement committing on its own, and its journal row
// is written after the last one. A failure part way leaves the earlier
// statements applied and the migration pending, so every statement in such a
// file must be safe to run again.
export const NO_TRANSACTION_MARKER = "-- migrate:no-transaction";

export function runsOutsideTransaction(statements: readonly string[]): boolean {
  return statements[0]?.trimStart().startsWith(NO_TRANSACTION_MARKER) ?? false;
}
const expectedLegacyTables = [
  "api_keys",
  "events",
  "pull_requests",
  "queue_messages",
  "sessions",
  "turns",
  "unassigned_sessions",
  "workers",
] as const;

export interface MigrationSummary {
  /** Journal rows written for a legacy M0 schema that predates Drizzle. */
  readonly adopted: number;
  /** Migrations newly applied in this run. */
  readonly applied: number;
  /** Journal rows after the run. */
  readonly total: number;
}

// Bounded so a frozen database fails the one-shot migrate instead of holding
// `up` forever, and loose enough for a DDL statement that rewrites a table
// or waits out a lock held by a running API. Raise it, or make it a setting,
// once a migration needs longer.
const MIGRATION_POOL_TIMEOUTS: PoolTimeouts = {
  connectMs: 5_000,
  statementMs: 300_000,
  queryMs: 330_000,
};

const MIGRATION_LOCK_KEY = "db:migrate";

export interface MigrateDatabaseOptions {
  readonly logger?: StructuredLogger;
  readonly timeouts?: PoolTimeouts;
  readonly migrationsFolder?: string;
}

export async function migrateDatabase(
  databaseUrl: string,
  options: MigrateDatabaseOptions = {},
): Promise<MigrationSummary> {
  const logger = options.logger ?? createLogger();
  const pool = createEnforcedPool(
    databaseUrl,
    logger,
    "migrate",
    options.timeouts ?? MIGRATION_POOL_TIMEOUTS,
  );
  const migrationsFolder = options.migrationsFolder ?? MIGRATIONS_FOLDER;
  // A second migrate (a manual run beside the Helm hook Job) waits here and
  // then finds nothing pending; unlocked, its DROP INDEX CONCURRENTLY IF
  // EXISTS could remove an index the first one already recorded as built.
  const lock = await pool.connect().catch(async (error: unknown) => {
    await pool.end();
    throw error;
  });
  try {
    await takeMigrationLock(lock);
    const adopted = await adoptLegacyM0Schema(pool, migrationsFolder);
    const before = await countJournal(pool);
    const client = await pool.connect();
    // A migration's RAISE NOTICE is what it reports to the operator; the
    // server's own notices ("… does not exist, skipping") are not.
    const notice = (message: {
      message: string | undefined;
      where?: string | undefined;
    }) => {
      if (!message.where?.includes("at RAISE")) return;
      // Not `message`: the logger drops a field named like a message body.
      logger.info("db.migrate.notice", { notice: message.message ?? "" });
    };
    client.on("notice", notice);
    try {
      const { unknown } = await applyPendingMigrations(
        client,
        readMigrations(migrationsFolder),
      );
      if (unknown > 0) {
        logger.info("db.migrate.newer_database", { migrations: unknown });
      }
    } finally {
      client.off("notice", notice);
      client.release();
    }
    const total = await countJournal(pool);
    const summary: MigrationSummary = {
      adopted,
      applied: total - before,
      total,
    };
    const outcome =
      adopted > 0 ? "adopted" : summary.applied > 0 ? "applied" : "noop";
    logger.info(`db.migrate.${outcome}`, { ...summary });
    return summary;
  } finally {
    // Closing the session releases its lock.
    lock.release(true);
    await pool.end();
  }
}

// Polled rather than waited on: a blocking pg_advisory_lock is an open
// transaction, and the holder's CREATE INDEX CONCURRENTLY waits for every
// open transaction to end, so the two would wait on each other. No deadline
// of its own: the holder's session ending frees the lock, and the caller's
// (the Job's activeDeadlineSeconds) bounds the whole run.
async function takeMigrationLock(client: PoolClient): Promise<void> {
  for (;;) {
    const { rows } = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [MIGRATION_LOCK_KEY],
    );
    if (rows[0]?.locked) return;
    await Bun.sleep(1_000);
  }
}

async function countJournal(pool: Pool): Promise<number> {
  const journal = await pool.query<{ exists: boolean }>(
    "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists",
  );
  if (!journal.rows[0]?.exists) {
    return 0;
  }
  const count = await pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM "drizzle"."__drizzle_migrations"',
  );
  return Number(count.rows[0]?.count ?? 0);
}

/** One connection: a pg client, or a PGlite database in tests. */
interface SqlConnection {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * Migrates a test or bench database. Takes a drizzle database over a PGlite
 * database or a pg pool, whose `$client` drizzle sets but types only for some
 * callers.
 */
export async function migrate(
  database: object,
  config: { readonly migrationsFolder: string },
): Promise<void> {
  const db = database as { readonly $client?: SqlConnection | Pool };
  if (db.$client === undefined) {
    throw new Error("migrate needs a drizzle database with a $client");
  }
  const migrations = readMigrations(config.migrationsFolder);
  if (!(db.$client instanceof Pool)) {
    // PGlite runs Postgres in single-user mode, where a concurrent index
    // build fails ("tuple concurrently updated"); with one connection there
    // is nothing for it to wait out.
    await applyPendingMigrations(
      db.$client,
      migrations.map((migration) => ({
        ...migration,
        sql: migration.sql.map((statement) =>
          statement.replaceAll(/\bINDEX CONCURRENTLY\b/g, "INDEX"),
        ),
      })),
    );
    return;
  }
  const client = await db.$client.connect();
  try {
    await applyPendingMigrations(client, migrations);
  } finally {
    client.release();
  }
}

// Pending is every packaged migration the database has no row for, not only
// those newer than its newest row: a branch merged late brings a migration
// older than ones already applied. Runs of ordinary migrations share one
// transaction. `unknown` counts the rows a newer build left.
async function applyPendingMigrations(
  client: SqlConnection,
  migrations: readonly Migration[],
): Promise<{ unknown: number }> {
  const packaged = new Set(migrations.map(({ when }) => when));
  await createJournalTable(client);
  const { rows } = await client.query(
    'SELECT hash, created_at AS "when" FROM "drizzle"."__drizzle_migrations"',
  );
  const applied = (rows as { hash: string; when: string | number }[]).map(
    ({ hash, when }): AppliedMigration => ({ hash, when: Number(when) }),
  );
  const problem = appliedMigrationsProblem(migrations, applied);
  if (problem) {
    throw new Error(`Refusing to migrate, nothing was changed: ${problem}`);
  }
  const done = new Set(applied.map(({ when }) => when));
  let batch: Migration[] = [];
  for (const migration of migrations) {
    if (done.has(migration.when)) {
      continue;
    }
    if (!runsOutsideTransaction(migration.sql)) {
      batch.push(migration);
      continue;
    }
    await applyInTransaction(client, batch);
    batch = [];
    for (const statement of migration.sql) {
      await client.query(statement);
    }
    await recordAppliedMigrations(client, [migration]);
  }
  await applyInTransaction(client, batch);
  return { unknown: [...done].filter((when) => !packaged.has(when)).length };
}

async function applyInTransaction(
  client: SqlConnection,
  migrations: readonly Migration[],
): Promise<void> {
  if (migrations.length === 0) {
    return;
  }
  await client.query("BEGIN");
  try {
    for (const migration of migrations) {
      for (const statement of migration.sql) {
        await client.query(statement);
      }
    }
    await recordAppliedMigrations(client, migrations);
    await client.query("COMMIT");
  } catch (error) {
    // A ROLLBACK on a dead connection fails too; the statement's own error
    // is the one to report.
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

async function adoptLegacyM0Schema(
  pool: Pool,
  migrationsFolder: string,
): Promise<number> {
  const state = await pool.query<{
    claim_token: boolean;
    migration_journal: string | null;
    receipts: string | null;
    sessions: string | null;
    turn_sequence: string | null;
  }>(`
    SELECT
      to_regclass('public.sessions')::text AS sessions,
      to_regclass('public.events_attempt_sequence_uniq')::text AS receipts,
      to_regclass('public.turns_session_sequence_uniq')::text AS turn_sequence,
      to_regclass('drizzle.__drizzle_migrations')::text AS migration_journal,
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'queue_messages'
          AND column_name = 'claim_token'
      ) AS claim_token
  `);
  const current = state.rows[0];
  if (!current || current.sessions === null || current.migration_journal) {
    return 0;
  }

  const tables = await pool.query<{ table_name: string }>(`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  const present = new Set(tables.rows.map(({ table_name }) => table_name));
  const missing = expectedLegacyTables.filter((table) => !present.has(table));
  if (missing.length > 0) {
    throw new Error(
      `Refusing to adopt incomplete legacy M0 schema; missing: ${missing.join(", ")}`,
    );
  }

  const migrations = readMigrations(migrationsFolder);
  // 0002/0003 are detected by their last statement so a partially applied
  // raw init is not recorded as complete.
  const applied0002 = current.receipts !== null;
  const applied0003 = current.turn_sequence !== null;
  if ((applied0002 && !current.claim_token) || (applied0003 && !applied0002)) {
    throw new Error(
      "Refusing to adopt legacy schema with migrations applied out of order",
    );
  }
  const appliedCount = applied0003
    ? 4
    : applied0002
      ? 3
      : current.claim_token
        ? 2
        : 1;
  if (migrations.length < appliedCount) {
    throw new Error(
      `Legacy schema requires ${appliedCount} migration files, found ${migrations.length}`,
    );
  }
  const applied = migrations.slice(0, appliedCount);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await recordAppliedMigrations(client, applied);
    await client.query("COMMIT");
    return applied.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Writes journal rows for migrations that were applied by hand, in the shape
 * Drizzle's migrator used (`hash`, `created_at` = the migration's time). Also used
 * by tests that need a database standing at one exact migration.
 */
export async function recordAppliedMigrations(
  client: SqlConnection,
  migrations: readonly { hash: string; when: number }[],
): Promise<void> {
  await createJournalTable(client);
  for (const migration of migrations) {
    await client.query(
      'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)',
      [migration.hash, migration.when],
    );
  }
}

async function createJournalTable(client: SqlConnection): Promise<void> {
  await client.query('CREATE SCHEMA IF NOT EXISTS "drizzle"');
  await client.query(`
    CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);
}

/** What infra/compose.core.yml falls back to for POSTGRES_PASSWORD. */
export const COMPOSE_DEFAULT_OWNER_PASSWORD = "dev";

/**
 * Refuses a Compose installation whose database owner has a blank password
 * or the one compose.core.yml ships, unless it is a test stack. The chart
 * and an outside database pass APP_DATABASE_URL and are not asked: their
 * owner is not Compose's to set. Says what to change, never the value.
 */
function requireOwnerPassword(environment: NodeJS.ProcessEnv): void {
  if (environment.APP_DATABASE_URL || !environment.POSTGRES_APP_PASSWORD)
    return;
  if (environment.INSTALLATION_PROFILE?.trim() === "test") return;
  const password = connectionPassword(environment.DATABASE_URL ?? "");
  if (password !== undefined && password !== COMPOSE_DEFAULT_OWNER_PASSWORD)
    return;
  throw new Error(
    `Refusing to migrate, nothing was changed: the database owner's password (POSTGRES_PASSWORD) is blank or the compose file's public default. Change it in the database first, then in the setting; the setting alone leaves migrate unable to connect. 1) make a value: openssl rand -hex 16. 2) type it at the prompt of: docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\\password"'. 3) set POSTGRES_PASSWORD to the same value and start again. No data is lost. A test stack sets INSTALLATION_PROFILE=test instead`,
  );
}

/** `db:migrate`, the one-shot step: its lines name it werft-migrate. */
export async function main(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  setLogIdentity({
    service: MIGRATE_SERVICE,
    version: imageVersion(environment),
  });
  const databaseUrl = environment.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to run database migrations");
  }
  requireOwnerPassword(environment);
  const { adopted, applied, total } = await migrateDatabase(databaseUrl);
  const pool = createEnforcedPool(
    databaseUrl,
    createLogger(),
    "migrate",
    MIGRATION_POOL_TIMEOUTS,
  );
  try {
    await noteFreshDatabase(
      drizzle(pool, { schema }),
      adopted === 0 && applied === total,
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  startProcess({ service: MIGRATE_SERVICE });
  await main();
}
