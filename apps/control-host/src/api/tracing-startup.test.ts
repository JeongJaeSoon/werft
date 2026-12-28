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
import { createMonitoringPipeline } from "../monitoring/pipeline.ts";
import { leaseHeaders, newLease } from "../testing/ingest.ts";
import { ambiguousPathGuard } from "./ambiguous-path.ts";
import { startTelemetryIngest } from "./tracing-startup.ts";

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

  function start(options: { conversationRuntime: boolean }) {
    const sink = new MemoryLogSink();
    const listener = startTelemetryIngest(
      parseTracingSettings({}),
      {
        ingestSizes: async () => {
          throw new Error("settings read in a test that sends no spans");
        },
      },
      {
        db,
        pipeline: createMonitoringPipeline({
          local: createLogger({ sinks: [] }),
          resource: {},
          sharedResource: {},
        }),
        logger: createLogger({ sinks: [sink] }),
        guard: ambiguousPathGuard({ info: () => {} }),
        companyRules: async () => null,
        conversationRuntime: options.conversationRuntime,
        port: 0,
      },
    );
    return { listener, records: sink.records };
  }

  const traces = (
    { port }: { port: number },
    bearer: string,
    headers: Record<string, string> = {},
  ) =>
    fetch(`http://127.0.0.1:${port}/v1/traces`, {
      method: "POST",
      headers: {
        ...headers,
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: "{}",
    });

  test("with nothing in the environment it listens, logs its port, and opens the conversation lane only with the runtime on", async () => {
    const bearer = `runtime-${crypto.randomUUID()}`;
    await createPostgresConversationRuntimeTokenStore(db).enroll({
      tokenHash: hashToken(bearer),
      seat: "runtime-0",
      runtimeId: crypto.randomUUID(),
      via: { kind: "socket" },
      now: new Date(),
    });
    const answers: number[] = [];
    for (const conversationRuntime of [true, false]) {
      const { listener, records } = start({ conversationRuntime });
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
            fields: { port: listener.port },
          },
        ]);
        // The runtime's bearer with no lease: 400 in its lane, and an
        // unknown session credential without one.
        answers.push((await traces(listener, bearer)).status);
      } finally {
        await listener.close();
      }
    }
    expect(answers).toEqual([400, 401]);
  });

  test("[보안] a runtime token taken back is refused 401 at its next request", async () => {
    const bearer = ["runtime", "bearer", "revoked", "b".repeat(24)].join("-");
    const tokens = createPostgresConversationRuntimeTokenStore(db);
    const enrolled = await tokens.enroll({
      tokenHash: hashToken(bearer),
      seat: "runtime-1",
      runtimeId: crypto.randomUUID(),
      via: { kind: "socket" },
      now: new Date(),
    });
    if (enrolled.outcome === "seat_revoked") throw new Error("seat revoked");
    const { listener } = start({ conversationRuntime: true });
    const lease = leaseHeaders(newLease());
    try {
      // Live, it is asked for its turn, and there is none.
      expect((await traces(listener, bearer, lease)).status).toBe(404);
      await tokens.revoke({
        id: enrolled.token.id,
        reason: "operator",
        now: new Date(),
      });
      const refused = await traces(listener, bearer, lease);
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({
        error: { code: "UNAUTHORIZED" },
      });
    } finally {
      await listener.close();
    }
  });
});
