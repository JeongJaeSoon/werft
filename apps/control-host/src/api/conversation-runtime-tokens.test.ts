import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import { type ConversationRuntimeTurns, hashToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { enrolledRuntimeTokens } from "../testing/runtime-tokens.ts";
import { createApiApp } from "./app.ts";
import {
  conversationRuntimeRoutes,
  conversationRuntimeTokenOf,
} from "./conversation-runtime.ts";
import { registerConversationRuntimeRoutes } from "./routes/workers/conversation-runtime.ts";

const bearer = () => `runtime-${randomUUID()}`;
const shaped = (prefix: string) =>
  `${prefix}${randomBytes(32).toString("base64url")}`;

describe("B13 a worker's bearer never reaches the runtime token table", () => {
  test("wsc_, a session credential, is no runtime token and is not looked up", async () => {
    const tokens = enrolledRuntimeTokens([bearer()]);
    expect(await tokens.tokenOf(shaped("wsc_"))).toBeNull();
    expect(tokens.counted.lookups).toBe(0);
  });

  test("wln_, a launch nonce, is no runtime token and is not looked up", async () => {
    const tokens = enrolledRuntimeTokens([bearer()]);
    expect(await tokens.tokenOf(shaped("wln_"))).toBeNull();
    expect(tokens.counted.lookups).toBe(0);
  });

  test("no bearer and an empty one are not looked up; any other bearer is, wrt_ too", async () => {
    const tokens = enrolledRuntimeTokens([bearer()]);
    expect([await tokens.tokenOf(null), await tokens.tokenOf("")]).toEqual([
      null,
      null,
    ]);
    expect(tokens.counted.lookups).toBe(0);
    expect(await tokens.tokenOf(shaped("wrt_"))).toBeNull();
    expect(await tokens.tokenOf(bearer())).toBeNull();
    expect(tokens.counted.lookups).toBe(2);
  });
});

/** The runtime routes over `store`, a poll's own lines logged to `sink`. */
function runtimeRoutes(
  tokenOf: ReturnType<typeof enrolledRuntimeTokens>["tokenOf"],
) {
  const sink = new MemoryLogSink();
  const logger = new StructuredLogger({ sinks: [sink] });
  const turns = {
    async nextTurn() {
      logger.info("probe.next_turn");
      return null;
    },
  } as unknown as ConversationRuntimeTurns;
  const app = createApiApp({
    registerInternalRoutes: (router) =>
      registerConversationRuntimeRoutes(router, {
        turns,
        readTools: {
          call: async () => ({ outcome: "read", text: "{}" }),
          decide: async () => ({ outcome: "accepted" }),
        },
        runtimeTokenOf: tokenOf,
        logger,
      }),
  });
  const poll = (token: string) =>
    app.request("/internal/conversation-runtime/next-turn", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ runtime_id: randomUUID() }),
    });
  return { poll, sink };
}

describe("the runtime routes take the bearer's token from the table", () => {
  test("B13 a session credential on a runtime route is 403 and the table is not asked", async () => {
    const tokens = enrolledRuntimeTokens([bearer()]);
    const response = await runtimeRoutes(tokens.tokenOf).poll(shaped("wsc_"));
    expect(response.status).toBe(403);
    expect(tokens.counted.lookups).toBe(0);
  });

  test("only an enrolled bearer opens the routes", async () => {
    const enrolled = bearer();
    const routes = runtimeRoutes(enrolledRuntimeTokens([enrolled]).tokenOf);
    expect((await routes.poll(bearer())).status).toBe(403);
    expect((await routes.poll("")).status).toBe(401);
    expect((await routes.poll(enrolled)).status).toBe(200);
  });

  test("a request's lines carry its token's id, and no line carries the bearer or its hash", async () => {
    const current = bearer();
    const tokens = enrolledRuntimeTokens([current]);
    const routes = runtimeRoutes(tokens.tokenOf);
    expect((await routes.poll(current)).status).toBe(200);
    const token = await tokens.store.byHash(hashToken(current));
    const lines = routes.sink.records.filter(
      (record) =>
        record.event === "probe.next_turn" ||
        record.message === "probe.next_turn",
    );
    expect(lines.map((line) => line.runtime_token_id)).toEqual([token?.id]);
    const written = JSON.stringify(routes.sink.records);
    expect(written).not.toContain(current);
    expect(written).not.toContain(
      Buffer.from(hashToken(current)).toString("hex"),
    );
  });
});

describe("the internal listener's runtime routes at start", () => {
  test("are none while the runtime is off, and once on have taken back an older API's env tokens", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema: tables }) as unknown as Database;
      await client.query(
        "INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin) VALUES ($1, 'default', $2, 'env')",
        [randomUUID(), hashToken(bearer())],
      );
      const live = async () =>
        (
          await client.query(
            "SELECT id FROM conversation_runtime_tokens WHERE revoked_at IS NULL",
          )
        ).rows.length;
      const routes = (on: boolean) =>
        conversationRuntimeRoutes(
          schema.createPostgresConversationRuntimeTokenStore(db),
          on,
          new StructuredLogger({ sinks: [new MemoryLogSink()] }),
          {
            turns: {} as ConversationRuntimeTurns,
            readTools: {
              call: async () => ({ outcome: "read", text: "{}" }),
              decide: async () => ({ outcome: "accepted" }),
            },
            followUpTool: { call: async () => ({ outcome: "none_set" }) },
            waitTool: { call: async () => ({ outcome: "none_set" }) },
            scheduledWorkTool: {
              call: async () => ({ outcome: "refused", reason: "not_found" }),
            },
            handoffTools: { call: async () => ({ outcome: "unknown_turn" }) },
          },
        );
      expect(await routes(false)).toEqual({});
      expect(await live()).toBe(1);
      expect((await routes(true)).conversationRuntime).toBeDefined();
      expect(await live()).toBe(0);
    } finally {
      await client.close();
    }
  });
});

describe("a token taken back is refused by every API process at its next call", () => {
  test("B21 revoked through one API process, the other's next call is 403 with nothing cached", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema: tables }) as unknown as Database;
      const first = schema.createPostgresConversationRuntimeTokenStore(db);
      const second = schema.createPostgresConversationRuntimeTokenStore(db);
      const value = shaped("wrt_");
      const enrolled = await first.enroll({
        tokenHash: hashToken(value),
        seat: "runtime-pod-a",
        runtimeId: randomUUID(),
        via: { kind: "socket" },
        now: new Date(),
      });
      if (enrolled.outcome === "seat_revoked") throw new Error("seat revoked");
      const viaFirst = runtimeRoutes(conversationRuntimeTokenOf(first));
      const viaSecond = runtimeRoutes(conversationRuntimeTokenOf(second));
      expect((await viaFirst.poll(value)).status).toBe(200);
      expect((await viaSecond.poll(value)).status).toBe(200);

      await first.revoke({
        id: enrolled.token.id,
        reason: "operator",
        now: new Date(),
      });

      expect((await viaSecond.poll(value)).status).toBe(403);
      expect((await viaFirst.poll(value)).status).toBe(403);
    } finally {
      await client.close();
    }
  });
});
