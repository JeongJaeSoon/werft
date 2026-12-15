import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { createPostgresConversationRuntimeTokenStore } from "@werft-ai/db";
import {
  createLogger,
  MemoryLogSink,
  parseTracingSettings,
} from "@werft-ai/observability";
import { hashToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { ambiguousPathGuard } from "./ambiguous-path.ts";
import type { ConversationRuntimeConfig } from "./conversation-runtime.ts";
import {
  startTelemetryIngest,
  warnCollectorOnEgressAllowlist,
} from "./tracing-startup.ts";

const ON = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
  OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20SECRET-HEADER-VALUE",
  TRACE_INGEST_URL: "http://api.internal:4319",
};

function run(env: Record<string, string>, collector = ON) {
  const sink = new MemoryLogSink();
  const warned = warnCollectorOnEgressAllowlist(
    parseTracingSettings(collector),
    env,
    createLogger({ sinks: [sink] }),
  );
  return { warned, records: sink.records };
}

describe("collector on an egress allowlist", () => {
  test("warns once, naming the host and the list but no secret", () => {
    const { warned, records } = run({
      EGRESS_PRIVATE_ALLOWLIST: "collector.internal:4318",
      EGRESS_ALLOWLIST: "api.anthropic.com:443",
    });
    expect(warned).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      level: "warn",
      event: "tracing.collector_on_egress_allowlist",
      fields: {
        collector_host: "collector.internal",
        allowlists: ["EGRESS_PRIVATE_ALLOWLIST"],
      },
    });
    expect(JSON.stringify(records)).not.toContain("SECRET-HEADER-VALUE");
  });

  test("reads the list as the egress proxy does and compares the host only", () => {
    const listed = (endpoint: string, list: string) =>
      run(
        { EGRESS_ALLOWLIST: list },
        { ...ON, OTEL_EXPORTER_OTLP_ENDPOINT: endpoint },
      ).warned;
    const collector = "http://Collector.Internal:4318/v1/traces";
    expect(
      listed(collector, "api.anthropic.com:443, collector.internal:443"),
    ).toBe(true);
    // The proxy refuses to start on an entry without a port; it allows nothing.
    expect(listed(collector, "collector.internal")).toBe(false);
    expect(listed(collector, "other.internal:4318")).toBe(false);
    expect(listed("http://[::1]:4318/v1/traces", "[::1]:4318")).toBe(true);
    // A trailing dot names the same host to the proxy.
    expect(listed(collector, "Collector.Internal.:4318")).toBe(true);
    expect(
      listed("http://collector.internal.:4318", "collector.internal:4318"),
    ).toBe(true);
  });

  test("stays silent for a collector that is not listed, and when export is off", () => {
    expect(run({ EGRESS_PRIVATE_ALLOWLIST: "other.internal:4318" })).toEqual({
      warned: false,
      records: [],
    });
    expect(
      run({ EGRESS_PRIVATE_ALLOWLIST: "collector.internal:4318" }, {} as never),
    ).toEqual({ warned: false, records: [] });
  });
});

describe("startTelemetryIngest", () => {
  let client: PGlite;
  let db: Database;
  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });

  function start(
    settings: Parameters<typeof startTelemetryIngest>[0],
    options: { conversationRuntime?: ConversationRuntimeConfig | null } = {},
  ) {
    const sink = new MemoryLogSink();
    const reads = { count: 0 };
    const read = async () => {
      reads.count += 1;
      throw new Error("settings read in a test that sends no spans");
    };
    const listener = startTelemetryIngest(
      settings,
      { ingestSizes: read, traceContent: read },
      {
        db,
        logger: createLogger({ sinks: [sink] }),
        guard: ambiguousPathGuard({ warn: () => {} }),
        conversationRuntime: options.conversationRuntime ?? null,
        port: 0,
      },
    );
    return { listener, records: sink.records, reads };
  }

  test("opens nothing, reads no setting and logs nothing with tracing off", async () => {
    const off = start(undefined);
    expect(await off.listener).toBeUndefined();
    expect([off.records, off.reads.count]).toEqual([[], 0]);
  });

  test("on, it listens, logs its port, and opens the conversation lane only with the runtime on", async () => {
    const bearer = ["runtime", "bearer", "ingest", "b".repeat(24)].join("-");
    // In the token table, as the API puts its own bearers there at start.
    await createPostgresConversationRuntimeTokenStore(db).adoptEnv(
      [hashToken(bearer)],
      new Date(),
    );
    const answers: number[] = [];
    for (const conversationRuntime of [
      { tokens: [bearer], socketPath: "/run/turns.sock" },
      null,
    ]) {
      const { listener: started, records } = start(parseTracingSettings(ON), {
        conversationRuntime,
      });
      const listener = await started;
      try {
        expect(
          records.map(({ level, message, fields }) => ({
            level,
            message,
            fields,
          })),
        ).toEqual([
          {
            level: "info",
            message: "Telemetry ingest listening",
            fields: { port: listener?.port },
          },
        ]);
        // The runtime's bearer with no lease: 400 in its lane, and an
        // unknown session credential without one.
        const response = await fetch(
          `http://127.0.0.1:${listener?.port}/v1/traces`,
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${bearer}`,
              "content-type": "application/json",
            },
            body: "{}",
          },
        );
        answers.push(response.status);
      } finally {
        await listener?.close();
      }
    }
    expect(answers).toEqual([400, 401]);
  });
});
