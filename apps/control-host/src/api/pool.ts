import {
  createEnforcedPool,
  DEFAULT_POOL_MAX,
  enforcedConfig,
  HEARTBEAT_LOCK_TIMEOUT_MS,
  type PoolTimeouts,
  watchIdleErrors,
} from "@werft-ai/db/pool";
import type { StructuredLogger } from "@werft-ai/observability";
import { Pool } from "pg";

// Generous enough for a write that waits on another request's row lock,
// short enough that a frozen database turns into 503s within the window a
// reverse proxy allows (storage outages are retryable 503s, never requests that
// hang until the client gives up).
export const API_POOL_TIMEOUTS: PoolTimeouts = {
  connectMs: 5_000,
  statementMs: 10_000,
  queryMs: 20_000,
};

// Taken out of the API's connections, not added to them: a heartbeat is one
// short statement, and two connections serve one each millisecond.
export const HEARTBEAT_CONNECTIONS = 2;

export function createApiPool(
  connectionString: string,
  logger: StructuredLogger,
  timeouts: PoolTimeouts = API_POOL_TIMEOUTS,
): Pool {
  return createEnforcedPool(connectionString, logger, "api", timeouts, {
    max: DEFAULT_POOL_MAX - HEARTBEAT_CONNECTIONS,
  });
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
