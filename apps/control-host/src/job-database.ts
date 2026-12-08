import * as schema from "@werft-ai/db";
import { CommitNoticeSender, sendNoticesAfterCommit } from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

/**
 * Runs a one-shot job on a pool of its own and ends the pool whether the job
 * returns or throws. `name` tells the job apart in pg_stat_activity and in the
 * pool's idle-error log.
 */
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
  const pool = createEnforcedPool(
    databaseUrl,
    logger,
    name,
    JOB_POOL_TIMEOUTS,
    poolOptions,
  );
  try {
    return await work({ db: drizzle(pool, { schema }), pool });
  } finally {
    await pool.end();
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
