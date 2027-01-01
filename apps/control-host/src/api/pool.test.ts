import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import {
  WORKER_HEARTBEAT_INTERVAL_MS,
  WORKER_LEASE_SAFETY_MARGIN_MS,
} from "@werft-ai/contracts";
import { createPostgresProfileStore, type Database } from "@werft-ai/db";
import {
  DEFAULT_POOL_MAX,
  HEARTBEAT_BATCH_STATEMENT_MS,
  HEARTBEAT_LOCK_TIMEOUT_MS,
  LINE_RANKS,
  RequestDeadlineExceededError,
  runWithLineRank,
} from "@werft-ai/db/pool";
import { createLogger } from "@werft-ai/observability";
import { createOtelTracer } from "@werft-ai/observability/otel";
import { DEFAULT_LEASE_TTL_MS } from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";
import ts from "typescript";
import { assembledSource } from "../testing/assembled-source.ts";
import { withinRequest } from "./deadline.ts";
import {
  API_POOL_TIMEOUTS,
  createApiPool,
  createBeatPool,
  createProbePool,
  HEARTBEAT_CONNECTIONS,
  sizeApiPool,
} from "./pool.ts";

const url =
  "postgresql://user:secret@db.internal:5433/sessions?statement_timeout=0&query_timeout=0&application_name=api";

test("given the server's tracer, the api pool draws a span for a failed statement under a request", async () => {
  const names: string[] = [];
  const tracer = createOtelTracer({
    serviceName: "werft-api-test",
    sampler: { kind: "always_on", ratio: 1 },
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
  const client = {
    query: async (_sql: unknown) => {
      throw new Error("refused");
    },
  };
  pool.emit("connect", client);
  await tracer.withSpan("request", { kind: "server" }, async () => {
    await expect(client.query("SELECT 1")).rejects.toThrow("refused");
  });
  await tracer.shutdown();
  void pool.end();
  expect(names).toEqual(["SELECT", "request"]);
});

// Without the tracer argument createApiPool still works, so a server.ts that
// leaves it out would draw no statement span at all.
test("server.ts hands the api pool the process tracer", () => {
  const source = ts.createSourceFile(
    "server.ts",
    assembledSource(join(import.meta.dir, "server.ts")),
    ts.ScriptTarget.Latest,
    true,
  );
  const tracers: Array<string | null> = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "createApiPool"
    ) {
      tracers.push(node.arguments[3]?.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(tracers).toEqual(["tracer"]);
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

  test.each([
    // A stock PostgreSQL under the chart's default two apis and Compose's one.
    [100, 2, 8, 0],
    [100, 1, 8, 1],
    [200, 4, 18, 1],
    [400, 4, 58, 1],
    [400, 9, 25, 1],
  ])(
    "%d connections among %d apis give each %d, and all of them with every other role fit (%d more in a rollout)",
    async (maxConnections, apis, expected, surge) => {
      const pool = createApiPool(url, createLogger());
      pool.query = (async () => ({
        rows: [{ max_connections: String(maxConnections) }],
      })) as never;
      try {
        await sizeApiPool(pool, createLogger(), String(apis));
        expect(pool.options.max).toBe(expected);
        // 8 more an api outside this pool, 35 for the other roles, 30 for the
        // one-shot jobs and PostgreSQL's own 3.
        expect(
          (expected + 8) * (apis + surge) + 35 + 30 + 3,
        ).toBeLessThanOrEqual(maxConnections);
      } finally {
        void pool.end();
      }
    },
  );

  test.each([
    ["no replica count", undefined, "200", false],
    ["a replica count that is no number", "two", "200", false],
    ["a database too small for that many apis", "4", "100", true],
  ])(
    "%s leaves the api pool at its default",
    async (_name, apis, connections, warns) => {
      const lines: string[] = [];
      const logger = createLogger();
      logger.warn = (message: string) => void lines.push(message);
      const pool = createApiPool(url, logger);
      const before = pool.options.max;
      pool.query = (async () => ({
        rows: [{ max_connections: connections }],
      })) as never;
      try {
        await sizeApiPool(pool, logger, apis);
        expect(pool.options.max).toBe(before);
        expect(lines).toHaveLength(warns ? 1 : 0);
      } finally {
        void pool.end();
      }
    },
  );

  // The start waits for the database on this throw, count or no count.
  test.each([[undefined], ["1"]])(
    "sizing the api pool throws when the database does not answer (%s apis)",
    async (apis) => {
      const pool = createApiPool(url, createLogger());
      pool.query = (async () => {
        throw new Error("connection refused");
      }) as never;
      try {
        await expect(sizeApiPool(pool, createLogger(), apis)).rejects.toThrow(
          "connection refused",
        );
      } finally {
        void pool.end();
      }
    },
  );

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

// AuthenticationOk and ReadyForQuery: all pg needs to call itself connected.
const STARTUP_DONE = Buffer.from([
  0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49,
]);

/** Opens connections, and never answers a statement on one. */
async function silentPostgres() {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    socket.once("data", () => socket.write(STARTUP_DONE));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    address: `postgresql://user@127.0.0.1:${port}/sessions`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

describe("a read an answer waits for only so long", () => {
  test("lets go of its place in the line, and of the connection its statement is on", async () => {
    const { address, close } = await silentPostgres();
    const api = createApiPool(address, createLogger());
    const { photoVersions } = createPostgresProfileStore(
      drizzle(api) as unknown as Database,
    );
    const read = () =>
      withinRequest(50, () => photoVersions(randomUUID(), [randomUUID()]));
    const out: PoolClient[] = [];
    try {
      await expect(read()).rejects.toThrow();
      expect(api.totalCount).toBe(0);
      for (let held = 0; held < api.options.max; held++) {
        out.push(await api.connect());
      }
      // The pool's own timer may fire first, and its error comes wrapped.
      const late = await read().then(
        () => null,
        (error: Error) => error,
      );
      expect(
        [late, late?.cause].some(
          (error) => error instanceof RequestDeadlineExceededError,
        ),
      ).toBe(true);
      expect(api.waitingCount).toBe(0);
    } finally {
      for (const client of out) client.release();
      void api.end();
      close();
    }
  });
});

describe("the heartbeat's connections", () => {
  test("stand outside the api pool's line: with every api connection held and finishing work waiting, beats of any rank get both at once", async () => {
    const { address, close } = await silentPostgres();
    const logger = createLogger();
    const api = createApiPool(address, logger);
    const beat = createBeatPool(address, logger);
    const out: PoolClient[] = [];
    try {
      for (let held = 0; held < api.options.max; held++) {
        out.push(await api.connect());
      }
      const lined = [
        runWithLineRank("finishing", () => api.connect()),
        runWithLineRank("person", () => api.connect()),
      ];
      for (const waiter of lined) {
        // Turned away when the pool ends below.
        waiter.catch(() => {});
      }
      expect(api.waitingCount).toBe(2);
      // Both of them, one batch on each, under every rank.
      for (const rank of LINE_RANKS) {
        const beats = await Promise.all(
          Array.from({ length: HEARTBEAT_CONNECTIONS }, () =>
            runWithLineRank(rank, () => beat.connect()),
          ),
        );
        expect(beat.waitingCount).toBe(0);
        expect(api.waitingCount).toBe(2);
        for (const client of beats) client.release();
      }
    } finally {
      for (const client of out) client.release();
      void api.end();
      void beat.end();
      close();
    }
  });
});
