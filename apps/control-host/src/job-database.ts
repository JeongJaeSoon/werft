import {
  CommitNoticeSender,
  deletionsReplayed,
  sendNoticesAfterCommit,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import type { StructuredLogger } from "@werft-ai/observability";
import { AppError } from "@werft-ai/platform";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { WAITING_REASON } from "./pass-loop/loop.ts";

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
 * intervals. No work before the recorded deletions are carried out
 * (requireDeletionsReplayed).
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
      async ({ db, pool }) => {
        await requireDeletionsReplayed(db);
        return work({ db: sendNoticesAfterCommit(db, notices), pool });
      },
      poolOptions,
    );
  } finally {
    await notices.close();
  }
}

/** The pass did nothing (requireDeletionsReplayed); main.ts answers PASS_WAITING_EXIT. */
export class DeletionsNotReplayedError extends AppError {
  constructor() {
    super("unavailable", `nothing was done: ${WAITING_REASON}`);
  }
}

/**
 * Before a role's pass reads or sends anything: a database restored from a
 * backup has what was deleted since, until the API carries it out again.
 */
export async function requireDeletionsReplayed(
  db: NodePgDatabase<typeof schema>,
): Promise<void> {
  if (!(await deletionsReplayed(db))) throw new DeletionsNotReplayedError();
}
