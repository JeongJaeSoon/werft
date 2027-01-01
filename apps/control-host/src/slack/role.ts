import { CommitNoticeSender, sendNoticesAfterCommit } from "@werft-ai/db";
import {
  createEnforcedPool,
  JOB_POOL_TIMEOUTS,
  SEQUENTIAL_ROLE_POOL_MAX,
} from "@werft-ai/db/pool";
import * as schema from "@werft-ai/db/schema";
import type { SecretBox } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/node-postgres";
import { queueDatabaseUrl } from "../database-url.ts";
import { roleLogger } from "../role-logger.ts";
import type { RoleTelemetry } from "../wiring/role-telemetry.ts";
import {
  type ConfiguredKey,
  loadSecretKey,
  openSecretBox,
} from "../wiring/secret-box.ts";
import { slackCatalog, slackCatalogRegistry } from "./catalog.ts";
import { earlierNoticeNames } from "./earlier-notices.ts";
import { flushPassTracer } from "./traced-calls.ts";

type Environment = Readonly<Record<string, string | undefined>>;

type OpenedBox = {
  secretKey: SecretBox;
};

export function slackRoleStartup(environment: Environment): ConfiguredKey {
  queueDatabaseUrl(environment);
  return loadSecretKey(environment);
}

/**
 * Inbox events acted on at once, each in its own channel. Every one may hold
 * a pool client, so the pool grows by as many (see the connection budget in
 * the self-hosting database reference).
 */
export const SLACK_INBOX_CONCURRENCY = 4;

export const SLACK_ROLE_POOL_MAX =
  SEQUENTIAL_ROLE_POOL_MAX - 1 + SLACK_INBOX_CONCURRENCY;

/** What a pass child opens at its first pass and keeps for the next ones. */
export function openSlackRole(
  environment: Environment,
  telemetry: RoleTelemetry | null,
) {
  const logger = roleLogger(environment);
  const pool = createEnforcedPool(
    queueDatabaseUrl(environment),
    logger,
    "slack",
    JOB_POOL_TIMEOUTS,
    { max: SLACK_ROLE_POOL_MAX },
  );
  // What a pass tells (a session queued for the scheduler, a worker's next
  // input, a conversation turn) leaves after its commit, on a connection of
  // its own.
  const notices = new CommitNoticeSender(
    queueDatabaseUrl(environment),
    logger,
    "slack-notify",
  );
  const db = sendNoticesAfterCommit(drizzle(pool, { schema }), notices);
  const registry = slackCatalogRegistry(db);
  let opened: ReturnType<typeof openSecretBox> | undefined;
  return {
    environment,
    async openedBox(): Promise<OpenedBox> {
      opened ??= openSecretBox(db, slackRoleStartup(environment));
      return { secretKey: (await opened).box };
    },
    logger,
    pool,
    db,
    registry,
    catalog: slackCatalog(db, environment, registry),
    telemetry,
    nameEarlierNotices: earlierNoticeNames(db, logger),
    /** Sends the last of what its passes told and drew. */
    async close() {
      await pool.end();
      await notices.close();
      await flushPassTracer();
    },
  };
}

export type SlackRole = ReturnType<typeof openSlackRole>;
