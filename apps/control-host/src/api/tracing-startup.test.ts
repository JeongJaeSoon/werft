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
import { startTelemetryIngest } from "./tracing-startup.ts";

const ON = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.internal:4318",
  OTEL_EXPORTER_OTLP_HEADERS: "authorization=Bearer%20SECRET-HEADER-VALUE",
  TRACE_INGEST_URL: "http://api.internal:4319",
};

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
