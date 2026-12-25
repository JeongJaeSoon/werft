import {
  createEnforcedPool,
  DEFAULT_POOL_MAX,
  enforcedConfig,
  HEARTBEAT_CONNECTIONS,
  HEARTBEAT_LOCK_TIMEOUT_MS,
  type PoolTimeouts,
  watchIdleErrors,
} from "@werft-ai/db/pool";
import {
  type StructuredLogger,
  type Tracer,
  traceQueries,
} from "@werft-ai/observability";
import { messageOf } from "@werft-ai/platform";
import { Pool } from "pg";

export { HEARTBEAT_CONNECTIONS };

// Generous enough for a write that waits on another request's row lock,
// short enough that a frozen database turns into 503s within the window a
// reverse proxy allows (storage outages are retryable 503s, never requests that
// hang until the client gives up).
export const API_POOL_TIMEOUTS: PoolTimeouts = {
  connectMs: 5_000,
  statementMs: 10_000,
  queryMs: 20_000,
};

const DEFAULT_REQUEST_CONNECTIONS = DEFAULT_POOL_MAX - HEARTBEAT_CONNECTIONS;

/**
 * What one api holds outside its request pool: the heartbeats, the readiness
 * probe, two for address reports, two LISTEN and the notice sender.
 */
const API_FIXED_CONNECTIONS = HEARTBEAT_CONNECTIONS + 6;

/**
 * What the apis leave of `max_connections`: PostgreSQL's 3 for superusers,
 * 35 for the other roles (metrics 10, scheduler 9, reconciler 6, slack 10)
 * and three one-shot jobs of 10 that may overlap. The budget by role is in
 * apps/docs/content/docs/run-server/self-hosting/reference/database.mdx.
 */
const CONNECTIONS_FOR_OTHERS = 3 + 35 + 30;

/**
 * Sizes the request pool to this api's share of what the database takes. The
 * share is by the most apis there may be and the one more a rollout starts,
 * so neither a scale-out nor a rollout needs more than there is. It never
 * goes under the default, which also stands when the deployment did not say
 * how many apis there may be or the database does not answer.
 */
export async function sizeApiPool(
  pool: Pool,
  logger: StructuredLogger,
  apiMaxReplicas: string | undefined,
): Promise<void> {
  const replicas = Number(apiMaxReplicas);
  if (!(replicas >= 1)) return;
  const answer = await pool
    .query("SHOW max_connections")
    .catch((error: unknown) => {
      logger.warn("max_connections unread; the API keeps its default pool", {
        error: messageOf(error),
      });
    });
  if (!answer) return;
  const maxConnections = Number(answer.rows[0].max_connections);
  const forApis = maxConnections - CONNECTIONS_FOR_OTHERS;
  if (
    forApis <
    replicas * (DEFAULT_REQUEST_CONNECTIONS + API_FIXED_CONNECTIONS)
  ) {
    logger.warn(
      "The database takes too few connections for this many APIs beside the other roles; raise max_connections or run fewer",
      { max_connections: maxConnections, api_max_replicas: replicas },
    );
  }
  pool.options.max = Math.max(
    DEFAULT_REQUEST_CONNECTIONS,
    Math.floor(forApis / (replicas + 1)) - API_FIXED_CONNECTIONS,
  );
}

/** With `tracer`, each statement run under a request span draws a span. */
export function createApiPool(
  connectionString: string,
  logger: StructuredLogger,
  timeouts: PoolTimeouts = API_POOL_TIMEOUTS,
  tracer?: Tracer,
): Pool {
  const pool = createEnforcedPool(connectionString, logger, "api", timeouts, {
    max: DEFAULT_REQUEST_CONNECTIONS,
  });
  return tracer === undefined ? pool : traceQueries(pool, tracer);
}

// Heartbeats on connections of their own, so a beat never queues behind
// requests, finalizes and event writes.
export function createBeatPool(
  connectionString: string,
  logger: StructuredLogger,
  timeouts: PoolTimeouts = API_POOL_TIMEOUTS,
): Pool {
  return createEnforcedPool(
    connectionString,
    logger,
    "api-heartbeat",
    timeouts,
    { max: HEARTBEAT_CONNECTIONS, lockTimeoutMs: HEARTBEAT_LOCK_TIMEOUT_MS },
  );
}

// A pool of its own so probe traffic never competes with API requests for
// clients; max 1 caps the work a burst of probes can leave on the server.
export function createProbePool(
  connectionString: string,
  logger: StructuredLogger,
  timeoutMs = 2_000,
): Pool {
  return watchIdleErrors(
    new Pool({
      ...enforcedConfig(
        connectionString,
        {
          connectMs: timeoutMs,
          statementMs: timeoutMs,
          queryMs: timeoutMs * 2,
        },
        "probe",
      ),
      max: 1,
    }),
    logger,
    "probe",
  );
}
