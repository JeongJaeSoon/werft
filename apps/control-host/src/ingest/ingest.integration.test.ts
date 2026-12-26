// Real sockets: the listener, and what is behind it slow or not. No database.
import { afterAll, describe, expect, test } from "bun:test";
import { REQUEST_BODY_MAX_BYTES } from "@werft-ai/contracts";
import {
  createLogger,
  type IngestSizes,
  parseTracingSettings,
} from "@werft-ai/observability";
import { ambiguousPathGuard } from "../api/ambiguous-path.ts";
import {
  attemptOf,
  authenticatorOf,
  batch,
  CountingDrops,
  RecordingSink,
  TURN_TRACE,
  turnsOf,
} from "../testing/ingest.ts";
import { LoggedDropCounter } from "./adapters.ts";
import type { SpanSink } from "./ports.ts";
import { startIngestListener } from "./start.ts";

const stops: Array<() => unknown> = [];
afterAll(async () => {
  for (const stop of stops) await stop();
});

const SIZES: IngestSizes = {
  maxRequestBytes: 4 * 1024 * 1024,
  maxBytesPerMinute: 32 * 1024 * 1024,
};

/** The listener's address; `tok` is the one credential it knows. */
function listenerFor(
  sink: SpanSink,
  sizes: () => Promise<IngestSizes> = async () => SIZES,
) {
  const listener = startIngestListener({
    settings: parseTracingSettings({}),
    sizes,
    port: 0,
    authenticator: authenticatorOf({ tok: attemptOf() }),
    turns: turnsOf([TURN_TRACE]),
    sink,
    lines: { wanted: () => false, write: () => {} },
    spansWanted: () => true,
    ownProcesses: { serviceOf: async () => null },
    drops: new CountingDrops(),
    guard: ambiguousPathGuard({ info: () => {} }),
    logger: createLogger({ sinks: [] }),
  });
  stops.push(() => listener.stop(true));
  return `http://127.0.0.1:${listener.port}/v1/traces`;
}

function send(url: string, body: string, token: string) {
  return fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body,
  });
}

describe("spans that never get away", () => {
  test("ingest and a neighbouring heartbeat-like route keep their latency", async () => {
    let sends = 0;
    const url = listenerFor({
      send: () => {
        sends += 1;
        return new Promise(() => {});
      },
    });
    // Stands in for heartbeat and next-input: any route the same process serves.
    const heartbeat = Bun.serve({ port: 0, fetch: () => new Response("ok") });
    stops.push(() => heartbeat.stop(true));

    const ingestMs: number[] = [];
    const heartbeatMs: number[] = [];
    for (let i = 0; i < 30; i += 1) {
      let started = performance.now();
      const response = await send(url, batch({}), "tok");
      ingestMs.push(performance.now() - started);
      expect(response.status).toBe(200);
      started = performance.now();
      await fetch(`http://127.0.0.1:${heartbeat.port}/heartbeat`);
      heartbeatMs.push(performance.now() - started);
    }
    expect(sends).toBeGreaterThan(0);
    const max = (xs: number[]) => Math.max(...xs).toFixed(1);
    console.log(
      `stalled sends:ingest max ${max(ingestMs)} ms, heartbeat max ${max(heartbeatMs)} ms over 30 rounds`,
    );
    expect(Math.max(...ingestMs)).toBeLessThan(500);
    expect(Math.max(...heartbeatMs)).toBeLessThan(500);
  });
});

describe("two ports, one batch", () => {
  const big = batch({
    attributes: [["gen_ai.tool.call.result", "x".repeat(1024 * 1024)]],
  });

  test("the ingest port takes a batch the public port's cap refuses", async () => {
    expect(big.length).toBeGreaterThan(REQUEST_BODY_MAX_BYTES * 2);
    const url = listenerFor(new RecordingSink());
    expect((await send(url, big, "tok")).status).toBe(200);

    const publicLike = Bun.serve({
      port: 0,
      maxRequestBodySize: REQUEST_BODY_MAX_BYTES * 2,
      fetch: () => new Response("accepted"),
    });
    stops.push(() => publicLike.stop(true));
    const refused = await send(
      `http://127.0.0.1:${publicLike.port}/`,
      big,
      "tok",
    ).catch(() => undefined);
    expect(refused === undefined || refused.status === 413).toBe(true);
  });

  test("the request size setting, not the size the listener started with, holds a body on the socket", async () => {
    let maxRequestBytes = big.length - 1;
    const url = listenerFor(new RecordingSink(), async () => ({
      ...SIZES,
      maxRequestBytes,
    }));
    expect((await send(url, big, "tok")).status).toBe(413);
    maxRequestBytes = big.length;
    expect((await send(url, big, "tok")).status).toBe(200);
  });

  test("the API listeners' own cap is still the one in listeners.ts", async () => {
    const source = await Bun.file(
      new URL("../api/listeners.ts", import.meta.url),
    ).text();
    expect(source).toContain("? SETTINGS_IMPORT_BODY_MAX_BYTES * 2");
    expect(source).toContain(": REQUEST_BODY_MAX_BYTES * 2,");
    expect(source).not.toContain("TRACE_INGEST_MAX_REQUEST_BYTES");
  });
});

test("LoggedDropCounter counts per reason", () => {
  const warnings: unknown[] = [];
  const drops = new LoggedDropCounter({
    warn: (...args) => void warnings.push(args),
  });
  drops.dropped("queue_full", 3);
  drops.dropped("queue_full", 2);
  expect(drops.snapshot().queue_full).toBe(5);
  expect(warnings).toHaveLength(1);
});
