import { describe, expect, test } from "bun:test";
import { DEFAULT_POOL_MAX, HEARTBEAT_LOCK_TIMEOUT_MS } from "@werft-ai/db/pool";
import { createLogger } from "@werft-ai/observability";
import {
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
});
