import * as schema from "@werft-ai/db";
import {
  CommitNoticeSender,
  deletionsReplayed,
  sendNoticesAfterCommit,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import {
  logError,
  type StructuredLogger,
  sanitizeText,
} from "@werft-ai/observability";
import { AppError } from "@werft-ai/runtime-core";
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

/**
 * What a command or a role's pass did not catch, on stderr with exit 1 as an
 * uncaught throw would, but as a log record shows an error (logError), not as
 * the runtime prints one: its stack and its code, then the text and code of
 * each error under it, and no other property. A database's own error under
 * it gives its code alone: its text may quote a value of the statement.
 */
export function reportUncaught(error: unknown): void {
  process.exitCode = 1;
  if (!(error instanceof Error)) {
    console.error(sanitizeText(String(error)));
    return;
  }
  // Each line once: a failed query's code is also its driver error's.
  const lines = new Set<string>();
  const seen = new Set<Error>();
  const add = (e: unknown) => {
    if (!(e instanceof Error) || seen.has(e)) return;
    seen.add(e);
    const { stack, kind, message, code } = logError(e, true);
    if (e === error) lines.add(stack ?? message);
    else if (!("severity" in e)) lines.add(`caused by ${kind}: ${message}`);
    if (code !== undefined) lines.add(`code: ${code}`);
    if (e instanceof AggregateError) e.errors.forEach(add);
    add(e.cause);
  };
  add(error);
  console.error([...lines].join("\n"));
}

/** Runs a command's entry point; what it throws is reportUncaught's. */
export async function runReported(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    reportUncaught(error);
  }
}
