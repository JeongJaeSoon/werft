import * as schema from "@werft-ai/db";
import { CommitNoticeSender, sendNoticesAfterCommit } from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import {
  logError,
  type StructuredLogger,
  sanitizeText,
} from "@werft-ai/observability";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

/**
 * A one-shot job's pool of its own; `close` ends it. `name` tells the job
 * apart in pg_stat_activity and in the pool's idle-error log.
 */
export function openJobDatabase(
  name: string,
  databaseUrl: string,
  logger: StructuredLogger,
  poolOptions?: { max: number },
): {
  db: NodePgDatabase<typeof schema>;
  pool: Pool;
  close: () => Promise<void>;
} {
  const pool = createEnforcedPool(
    databaseUrl,
    logger,
    name,
    JOB_POOL_TIMEOUTS,
    poolOptions,
  );
  return { db: drizzle(pool, { schema }), pool, close: () => pool.end() };
}

/** Runs a one-shot job on openJobDatabase and closes it whether the job returns or throws. */
export async function withJobDatabase<T>(
  name: string,
  databaseUrl: string,
  logger: StructuredLogger,
  work: (database: {
    db: NodePgDatabase<typeof schema>;
    pool: Pool;
  }) => Promise<T>,
  poolOptions?: { max: number },
): Promise<T> {
  const { db, pool, close } = openJobDatabase(
    name,
    databaseUrl,
    logger,
    poolOptions,
  );
  try {
    return await work({ db, pool });
  } finally {
    await close();
  }
}

/**
 * As withJobDatabase, for a role's pass: what its transactions tell leaves
 * after they commit, on one connection of the pass's own
 * (`werft:<name>-notify`, opened at the first notice), so no commit of the
 * pass waits for the server's notify lock. The pass ends once the last of it
 * is sent: a notice told at the end of a pass is not left to the readers'
 * intervals.
 */
export async function withRoleDatabase<T>(
  name: string,
  databaseUrl: string,
  logger: StructuredLogger,
  work: (database: {
    db: NodePgDatabase<typeof schema>;
    pool: Pool;
  }) => Promise<T>,
  poolOptions?: { max: number },
): Promise<T> {
  const notices = new CommitNoticeSender(databaseUrl, logger, `${name}-notify`);
  try {
    return await withJobDatabase(
      name,
      databaseUrl,
      logger,
      ({ db, pool }) => work({ db: sendNoticesAfterCommit(db, notices), pool }),
      poolOptions,
    );
  } finally {
    await notices.close();
  }
}

/**
 * What a command or a role's pass did not catch, on stderr with exit 1 as an
 * uncaught throw would, but as a log record shows an error (logError), not as
 * the runtime prints one: its stack and its code, and no other property.
 */
export function reportUncaught(error: unknown): void {
  process.exitCode = 1;
  if (!(error instanceof Error)) {
    console.error(sanitizeText(String(error)));
    return;
  }
  const { stack, message, code } = logError(error, true);
  console.error(
    `${stack ?? message}${code === undefined ? "" : `\ncode: ${code}`}`,
  );
}

/** Runs a command's entry point; what it throws is reportUncaught's. */
export async function runReported(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    reportUncaught(error);
  }
}
