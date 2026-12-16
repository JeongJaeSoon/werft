import { describe, expect, test } from "bun:test";
import {
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import {
  DEFAULT_POOL_MAX,
  HEARTBEAT_BATCH_STATEMENT_MS,
  HEARTBEAT_LOCK_TIMEOUT_MS,
} from "@werft-ai/db/pool";
import { createLogger } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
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

test("given the server's tracer, the api pool draws a span for a statement under a request", async () => {
  const names: string[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-api-test",
    sampler: { kind: "always_on", ratio: 1 },
    headers: {},
    tenantHeaders: () => ({}),
    exporter: {
      export(batch, done) {
        names.push(...batch.map((span) => span.name));
        done({ code: 0 });
      },
      shutdown: async () => {},
    },
  });
  const pool = createApiPool(url, createLogger(), API_POOL_TIMEOUTS, tracer);
  // A client as pg hands it to the pool's connect listeners.
  const client = { query: async (_sql: unknown) => ({ rows: [] }) };
  pool.emit("connect", client);
  await tracer.withSpan("request", { kind: "server" }, () =>
    client.query("SELECT 1"),
  );
  await tracer.shutdown();
  void pool.end();
  expect(names).toEqual(["SELECT", "request"]);
});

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
    // The batch already running on the heartbeat connection, then its own:
    // each getting the connection and the statement, which waits on a row
    // no longer than the lock_timeout. A held row is skipped: the beat goes
    // once more on its own, then waits in line for a fresh beat's batch.
    // That wait and a failed batch's second try are beyond this.
    const batch = API_POOL_TIMEOUTS.connectMs + HEARTBEAT_BATCH_STATEMENT_MS;
    const worst = batch + batch;
    expect(HEARTBEAT_LOCK_TIMEOUT_MS).toBeLessThanOrEqual(
      HEARTBEAT_BATCH_STATEMENT_MS,
    );
    expect(worst).toBe(14_000);
    expect(allowed).toBe(18_000);
    expect(worst).toBeLessThanOrEqual(allowed);
  });
});
