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
  NO_MCP_SERVERS,
  narrowedMcpServers,
} from "./access-control/narrowed-mcp-servers.ts";
import {
  ONE_PLACE,
  sharedCredentialRefs,
} from "./access-control/shared-credential-refs.ts";
import { findPgError } from "./control-shared.ts";
import { APPLIED_MIGRATIONS_SQL } from "./migration-head.ts";
import {
  type AppliedMigration,
  MIGRATIONS_FOLDER,
  type Migration,
  migrationRefusal,
  pendingMigrations,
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

export interface MigrationSummary {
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

// The servers of the release before keep working during an upgrade, and one of
// their transactions can hold a table this run wants while it waits for one
// this run has. PostgreSQL ends either of the two after a second (40P01).
// Nothing is locked during these waits, so the servers catch up in them.
const DEADLOCK_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000];

interface DeadlockOptions {
  readonly logger?: StructuredLogger;
  /** The wait before each new try; a deadlock after the last one fails. */
  readonly deadlockWaitsMs?: readonly number[];
}

export interface MigrateDatabaseOptions extends DeadlockOptions {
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
    let run: MigrationRun;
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
      run = await applyPendingMigrations(
        client,
        readMigrations(migrationsFolder),
        { ...options, logger },
      );
    } finally {
      client.off("notice", notice);
      client.release();
    }
    const { unknown, ...summary } = run;
    if (unknown > 0) {
      logger.info("db.migrate.newer_database", { migrations: unknown });
    }
    const outcome = summary.applied > 0 ? "applied" : "noop";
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
  await applyMigrations(database, readMigrations(config.migrationsFolder));
}

/** The same with the migrations themselves, for ones no folder holds. */
export async function applyMigrations(
  database: object,
  migrations: readonly Migration[],
  options: DeadlockOptions = {},
): Promise<void> {
  const db = database as { readonly $client?: SqlConnection | Pool };
  if (db.$client === undefined) {
    throw new Error("migrate needs a drizzle database with a $client");
  }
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
      options,
    );
    return;
  }
  const client = await db.$client.connect();
  try {
    await applyPendingMigrations(client, migrations, options);
  } finally {
    client.release();
  }
}

interface MigrationRun extends MigrationSummary {
  /** Journal rows a newer build left. */
  readonly unknown: number;
}

// Pending is every packaged migration the database has no row for, not only
// those newer than its newest row: a branch merged late brings a migration
// older than ones already applied. Runs of ordinary migrations share one
// transaction.
async function applyPendingMigrations(
  client: SqlConnection,
  migrations: readonly Migration[],
  options: DeadlockOptions,
): Promise<MigrationRun> {
  const applied = await readApplied(client);
  const replaced = migrations.find(({ replaces }) => replaces)?.replaces;
  const pending = pendingMigrations(migrations, applied);
  const upTo = (tag: string) =>
    applied.length > 0 && pending.some((migration) => migration.tag === tag);
  const problem =
    migrationRefusal(
      migrations,
      applied,
      applied.length === 0 && (await hasSessions(client)),
    ) ??
    (upTo(ONE_PLACE) ? await sharedCredentialRefs(client) : null) ??
    (upTo(NO_MCP_SERVERS) ? await narrowedMcpServers(client) : null);
  if (problem) {
    throw new Error(`Refusing to migrate, nothing was changed: ${problem}`);
  }
  let batch: Migration[] = [];
  for (const migration of pending) {
    if (!runsOutsideTransaction(migration.sql)) {
      batch.push(migration);
      continue;
    }
    await retryDeadlocks(() => applyInTransaction(client, batch), options);
    batch = [];
    await retryDeadlocks(async () => {
      for (const statement of migration.sql) {
        await client.query(statement);
      }
      await recordAppliedMigrations(client, [migration]);
    }, options);
  }
  await retryDeadlocks(() => applyInTransaction(client, batch), options);
  const known = new Set(
    [...migrations, ...(replaced?.migrations ?? [])].map(({ when }) => when),
  );
  return {
    applied: pending.length,
    total: applied.length + pending.length,
    unknown: applied.filter(({ when }) => !known.has(when)).length,
  };
}

async function readApplied(client: SqlConnection): Promise<AppliedMigration[]> {
  if (!(await exists(client, "drizzle.__drizzle_migrations"))) return [];
  const { rows } = await client.query(APPLIED_MIGRATIONS_SQL);
  return (rows as { hash: string; when: string }[]).map(({ hash, when }) => ({
    hash,
    when: Number(when),
  }));
}

/** Whether the tables of a Werft are there, whatever its version. */
const hasSessions = (client: SqlConnection) =>
  exists(client, "public.sessions");

async function exists(client: SqlConnection, name: string): Promise<boolean> {
  const { rows } = await client.query(
    "SELECT to_regclass($1) IS NOT NULL AS found",
    [name],
  );
  return (rows[0] as { found: boolean }).found;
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

/**
 * Runs `apply` again when PostgreSQL ended it to break a deadlock. `apply` is
 * a whole transaction, which was rolled back, or a whole no-transaction
 * migration, whose every statement may run again.
 */
async function retryDeadlocks(
  apply: () => Promise<void>,
  {
    logger = createLogger(),
    deadlockWaitsMs = DEADLOCK_WAITS_MS,
  }: DeadlockOptions,
): Promise<void> {
  for (let tries = 1; ; tries++) {
    const started = performance.now();
    try {
      return await apply();
    } catch (error) {
      if (!findPgError(error, "40P01")) throw error;
      const waitMs = deadlockWaitsMs[tries - 1];
      if (waitMs === undefined) {
        throw new Error(
          `The migration met a deadlock ${tries} times in a row: it and another program using this database, such as a running server or a backup, each held what the other waited for. No data was lost. The migrations that finished stay applied, and the next run does the rest. Run the same command again. If it stops here again, run it once the backup or other long work on this database has ended, or when fewer sessions are running. Do not change the database by hand`,
          { cause: error },
        );
      }
      logger.warn("db.migrate.deadlock", {
        tries,
        ran_ms: Math.round(performance.now() - started),
        retry_in_ms: waitMs,
      });
      await Bun.sleep(waitMs);
    }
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

/** What asks for the owner's new password and puts it in the database. */
const OWNER_PASSWORD_PROMPT = String.raw`docker exec -it <postgres container> sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password"'`;

/**
 * Why migrate refuses the environment of a Compose installation whose
 * database owner has a blank password or the one compose.core.yml ships,
 * unless it is a test stack; null when it does not. The chart and an outside
 * database pass APP_DATABASE_URL and are not asked: their owner is not
 * Compose's to set. Says what to change, never the value. test-ops.sh upgrade
 * asks the same before it stops anything.
 */
export function ownerPasswordRefusal(
  environment: Readonly<Record<string, string | null | undefined>>,
): string | null {
  if (environment.APP_DATABASE_URL || !environment.POSTGRES_APP_PASSWORD)
    return null;
  if (environment.INSTALLATION_PROFILE?.trim() === "test") return null;
  const password = connectionPassword(environment.DATABASE_URL ?? "");
  if (password !== undefined && password !== COMPOSE_DEFAULT_OWNER_PASSWORD)
    return null;
  return `the database owner's password (POSTGRES_PASSWORD) is blank or the compose file's public default. Change it in the database first, then in the setting; the setting alone leaves migrate unable to connect. 1) make a value: openssl rand -hex 16. 2) type it at the prompt of: ${OWNER_PASSWORD_PROMPT}. 3) set POSTGRES_PASSWORD to the same value and run the same command again. No data is lost. A test stack sets INSTALLATION_PROFILE=test instead`;
}

/**
 * What is left to do where the database refused the owner's password in the
 * setting: the change ownerPasswordRefusal asks for stopped halfway.
 */
export function ownerPasswordMismatch(
  setting: string | null | undefined,
): string {
  const refused =
    "the database does not take the owner's password in the setting (POSTGRES_PASSWORD)";
  if (!setting || setting === COMPOSE_DEFAULT_OWNER_PASSWORD)
    return `${refused}, which is still the compose file's public default: the database is already changed and the setting is left. Set POSTGRES_PASSWORD to the value you typed into the database and run the same command again. If that value is lost, make another (openssl rand -hex 16) and type it at the prompt of: ${OWNER_PASSWORD_PROMPT}; then set POSTGRES_PASSWORD to it. No data is lost`;
  return `${refused}: only one of the two was changed. If the setting was changed, the database is left: type the setting's value at the prompt of: ${OWNER_PASSWORD_PROMPT}. If the database was changed, the setting is left: set POSTGRES_PASSWORD to the value you typed into the database. Then run the same command again. No data is lost`;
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
  const refusal = ownerPasswordRefusal(environment);
  if (refusal !== null) {
    throw new Error(`Refusing to migrate, nothing was changed: ${refusal}`);
  }
  const { applied, total } = await migrateDatabase(databaseUrl);
  const pool = createEnforcedPool(
    databaseUrl,
    createLogger(),
    "migrate",
    MIGRATION_POOL_TIMEOUTS,
  );
  try {
    await noteFreshDatabase(drizzle(pool, { schema }), applied === total);
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  startProcess({ service: MIGRATE_SERVICE });
  await main();
}
