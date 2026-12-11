import { describe, expect, test } from "bun:test";
import {
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import {
  DEFAULT_POOL_MAX,
  HEARTBEAT_BATCH_STATEMENT_MS,
  HEARTBEAT_GATHER_WAIT_MS,
  HEARTBEAT_LOCK_TIMEOUT_MS,
  HEARTBEAT_SINGLE_STATEMENT_MS,
} from "@werft-ai/db/pool";
import { createLogger } from "@werft-ai/observability";
import { DEFAULT_LEASE_TTL_MS } from "@werft-ai/platform";
import {
  API_POOL_TIMEOUTS,
  createApiPool,
  createBeatPool,
  createProbePool,
  HEARTBEAT_CONNECTIONS,
} from "./pool.ts";

const url =
  "postgresql://user:secret@db.internal:5433/sessions?statement_timeout=0&query_timeout=0&application_name=api";

describe("pool configuration", () => {
  test("both pools carry the enforced limits into pg", () => {
    const logger = createLogger();
    const api = createApiPool(url, logger, {
      connectMs: 1_000,
      statementMs: 2_000,
      queryMs: 4_000,
    });
    const probe = createProbePool(url, logger, 500);
    try {
      expect(api.options).toMatchObject({
        statement_timeout: 2_000,
        query_timeout: 4_000,
        connectionTimeoutMillis: 1_000,
      });
      expect(probe.options).toMatchObject({
        max: 1,
        statement_timeout: 500,
        query_timeout: 1_000,
        connectionTimeoutMillis: 500,
      });
    } finally {
      // Nothing connected; end() just settles the pools.
      void api.end();
      void probe.end();
    }
  });

  test("the heartbeat's two connections come out of the api's and bound their row lock wait at 2 seconds", () => {
    const logger = createLogger();
    // A lock_timeout written in the address cannot lift the heartbeat's: the
    // server takes the last of two settings of one option.
    const written = `${url}&options=${encodeURIComponent("-c lock_timeout=0")}`;
    const api = createApiPool(written, logger);
    const beat = createBeatPool(written, logger);
    try {
      expect(beat.options.max).toBe(HEARTBEAT_CONNECTIONS);
      expect(HEARTBEAT_CONNECTIONS).toBe(2);
      expect(api.options.max + beat.options.max).toBe(DEFAULT_POOL_MAX);
      expect(beat.options.options).toBe(
        `-c lock_timeout=0 -c lock_timeout=${HEARTBEAT_LOCK_TIMEOUT_MS}`,
      );
      expect(HEARTBEAT_LOCK_TIMEOUT_MS).toBe(2_000);
      expect(api.options.options).toBe("-c lock_timeout=0");
    } finally {
      void api.end();
      void beat.end();
    }
  });

  test("a heartbeat's worst path through the API lands before the worker gives the lease up", () => {
    // The worker gives its lease up the safety margin before the lease it
    // was last granted runs out, and sends the next beat an interval after
    // the one that renewed it: that beat has the rest.
    const allowed =
      DEFAULT_LEASE_TTL_MS -
      WORKER_LEASE_SAFETY_MARGIN_MS -
      WORKER_HEARTBEAT_INTERVAL_MS;
    // Waiting for a heartbeat connection to take it, getting that connection,
    // the batch statement, then on its own: getting an API connection and
    // its own statement, which waits on a row no longer than the lock_timeout.
    const worst =
      HEARTBEAT_GATHER_WAIT_MS +
      API_POOL_TIMEOUTS.connectMs +
      HEARTBEAT_BATCH_STATEMENT_MS +
      API_POOL_TIMEOUTS.connectMs +
      HEARTBEAT_SINGLE_STATEMENT_MS;
    expect(HEARTBEAT_LOCK_TIMEOUT_MS).toBeLessThanOrEqual(
      HEARTBEAT_SINGLE_STATEMENT_MS,
    );
    expect(worst).toBe(16_000);
    expect(allowed).toBe(18_000);
    expect(worst).toBeLessThanOrEqual(allowed);
  });
});
