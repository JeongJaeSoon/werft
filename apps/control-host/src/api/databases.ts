import {
  CommitNoticeSender,
  createPostgresConversationRolloutStore,
  heartbeatLane,
  sendNoticesAfterCommit,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import type { StructuredLogger } from "@werft-ai/observability";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import type { StoragePressure } from "./app.ts";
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
  const db = open(pool);
  // Heartbeats on connections of their own (see createBeatPool).
  const heartbeatDb = open(createBeatPool(connectionString, logger));
  // Made here, not in the worker unit of work, so the line's length can be
  // read beside the pool's.
  const beats = heartbeatLane(db, { heartbeatDb, logger });
  const storagePressure: StoragePressure = () => ({
    pool_waiting: pool.waitingCount,
    pool_total: pool.totalCount,
    pool_idle: pool.idleCount,
    heartbeat_waiting: beats.waiting(),
  });
  const rollouts = createPostgresConversationRolloutStore(db);
  return { db, heartbeatDb, beats, storagePressure, rollouts, open, notices };
}
