import * as schema from "@werft-ai/db";
import {
  CommitNoticeSender,
  createPostgresConversationRolloutStore,
  sendNoticesAfterCommit,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { createBeatPool } from "./pool.ts";

/**
 * The api's databases. What a transaction of any of them tells (a session's
 * new event, a queued turn, a wake for the scheduler or Slack) leaves after
 * it has committed, on one connection of its own beside the pools
 * (`werft:api-notify`): a NOTIFY inside the transaction would make every
 * such commit wait its turn for one lock of the whole server. `open` gives
 * another pool's database the same way; `notices` is closed after the pools,
 * so what their last commits told is still sent.
 */
export function apiDatabases(
  connectionString: string,
  logger: StructuredLogger,
  pool: Pool,
) {
  const notices = new CommitNoticeSender(
    connectionString,
    logger,
    "api-notify",
  );
  void notices.start();
  const open = (from: Pool) =>
    sendNoticesAfterCommit(drizzle(from, { schema }), notices);
  return {
    db: open(pool),
    // Heartbeats on connections of their own (see createBeatPool).
    heartbeatDb: open(createBeatPool(connectionString, logger)),
    get rollouts() {
      return createPostgresConversationRolloutStore(this.db);
    },
    open,
    notices,
  };
}
