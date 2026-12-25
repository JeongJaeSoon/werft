import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import {
  type ConversationRuntimeTurns,
  createMemoryConversationRuntimeTokenStore,
  hashToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { envRuntimeTokens } from "../testing/runtime-tokens.ts";
import { createApiApp } from "./app.ts";
import {
  adoptEnvRuntimeTokens,
  conversationRuntimeConfigFromEnv,
  conversationRuntimeRoutes,
  conversationRuntimeTokenOf,
} from "./conversation-runtime.ts";
import { registerConversationRuntimeRoutes } from "./routes/workers/conversation-runtime.ts";

const bearer = () => ["runtime", "bearer", randomUUID()].join("-");
const shaped = (prefix: string) =>
  `${prefix}${randomBytes(32).toString("base64url")}`;
const configOf = (tokens: string[]) => ({ tokens });

function refusalOf(env: Record<string, string>): string {
  try {
    conversationRuntimeConfigFromEnv(env);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

describe("B15 an API bearer shaped like one the server makes is refused at start", () => {
  test("wsc_, a session credential's prefix", () => {
    const value = shaped("wsc_");
    const message = refusalOf({ CONVERSATION_RUNTIME_TOKEN: value });
    expect(message).toBe(
      "CONVERSATION_RUNTIME_TOKEN must not start with wsc_, the prefix of a bearer the server makes",
    );
    expect(message).not.toContain(value);
  });

  test("wln_, a worker launch nonce's prefix", () => {
    const value = shaped("wln_");
    const message = refusalOf({ CONVERSATION_RUNTIME_TOKEN: value });
    expect(message).toBe(
      "CONVERSATION_RUNTIME_TOKEN must not start with wln_, the prefix of a bearer the server makes",
    );
    expect(message).not.toContain(value);
  });

  test("wrt_, an issued runtime token's prefix, current or previous", () => {
    const value = shaped("wrt_");
    expect(refusalOf({ CONVERSATION_RUNTIME_TOKEN: value })).toBe(
      "CONVERSATION_RUNTIME_TOKEN must not start with wrt_, the prefix of a bearer the server makes",
    );
    const message = refusalOf({
      CONVERSATION_RUNTIME_TOKEN: bearer(),
      CONVERSATION_RUNTIME_TOKEN_PREVIOUS: value,
    });
    expect(message).toBe(
      "CONVERSATION_RUNTIME_TOKEN_PREVIOUS must not start with wrt_, the prefix of a bearer the server makes",
    );
    expect(message).not.toContain(value);
  });
});

describe("B13 a worker's bearer never reaches the runtime token table", () => {
  test("wsc_, a session credential, is no runtime token and is not looked up", async () => {
    const tokens = envRuntimeTokens([bearer()]);
    expect(await tokens.tokenOf(shaped("wsc_"))).toBeNull();
    expect(tokens.counted.lookups).toBe(0);
  });

  test("wln_, a launch nonce, is no runtime token and is not looked up", async () => {
    const tokens = envRuntimeTokens([bearer()]);
    expect(await tokens.tokenOf(shaped("wln_"))).toBeNull();
    expect(tokens.counted.lookups).toBe(0);
  });

  test("no bearer and an empty one are not looked up; any other bearer is, wrt_ too", async () => {
    const tokens = envRuntimeTokens([bearer()]);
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
  tokenOf: ReturnType<typeof envRuntimeTokens>["tokenOf"],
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
    const tokens = envRuntimeTokens([bearer()]);
    const response = await runtimeRoutes(tokens.tokenOf).poll(shaped("wsc_"));
    expect(response.status).toBe(403);
    expect(tokens.counted.lookups).toBe(0);
  });

  test("a bearer dropped from the API's environment is refused once the API starts again", async () => {
    const current = bearer();
    const previous = bearer();
    const tokens = envRuntimeTokens([]);
    const logger = new StructuredLogger({ sinks: [new MemoryLogSink()] });
    await adoptEnvRuntimeTokens(
      tokens.store,
      configOf([current, previous]),
      logger,
    );
    const routes = runtimeRoutes(tokens.tokenOf);
    expect((await routes.poll(previous)).status).toBe(200);
    // Started again with the rotation done: the previous bearer is gone.
    await adoptEnvRuntimeTokens(tokens.store, configOf([current]), logger);
    expect((await routes.poll(previous)).status).toBe(403);
    expect((await routes.poll(current)).status).toBe(200);
  });

  test("with no bearer set only an enrolled one opens the routes, and a bearer set before is refused", async () => {
    const earlier = bearer();
    const enrolled = bearer();
    const tokens = envRuntimeTokens([earlier]);
    await adoptEnvRuntimeTokens(
      tokens.store,
      configOf([]),
      new StructuredLogger({ sinks: [new MemoryLogSink()] }),
    );
    await tokens.store.enroll({
      tokenHash: hashToken(enrolled),
      seat: "runtime-0",
      runtimeId: randomUUID(),
      via: { kind: "socket" },
      now: new Date(),
    });
    const routes = runtimeRoutes(tokens.tokenOf);
    for (const refused of [earlier, bearer()]) {
      expect((await routes.poll(refused)).status).toBe(403);
    }
    expect((await routes.poll("")).status).toBe(401);
    expect((await routes.poll(enrolled)).status).toBe(200);
  });

  test("a request's lines carry its token's id, and no line carries the bearer or its hash", async () => {
    const current = bearer();
    const tokens = envRuntimeTokens([current]);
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
  test("are given only once the environment's bearers are in the table, with a dropped one refused already", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
      const current = bearer();
      const dropped = bearer();
      await schema
        .createPostgresConversationRuntimeTokenStore(db)
        .adoptEnv([hashToken(current), hashToken(dropped)], new Date());
      // The table's writes begin a little late, so routes given before they
      // end would see the table as it was.
      const late = new Proxy(db, {
        get(target, property, receiver) {
          if (property !== "transaction") {
            return Reflect.get(target, property, receiver);
          }
          return async (...args: Parameters<Database["transaction"]>) => {
            await Bun.sleep(20);
            return target.transaction(...args);
          };
        },
      });
      const routes = await conversationRuntimeRoutes(
        schema.createPostgresConversationRuntimeTokenStore(late),
        configOf([current]),
        new StructuredLogger({ sinks: [new MemoryLogSink()] }),
        {
          turns: {} as ConversationRuntimeTurns,
          readTools: {
            call: async () => ({ outcome: "read", text: "{}" }),
            decide: async () => ({ outcome: "accepted" }),
          },
          followUpTool: { call: async () => ({ outcome: "none_set" }) },
          waitTool: { call: async () => ({ outcome: "none_set" }) },
          handoffTools: { call: async () => ({ outcome: "unknown_turn" }) },
        },
      );
      const { rows } = await client.query<{ live: number }>(
        "SELECT count(*)::int AS live FROM conversation_runtime_tokens WHERE revoked_at IS NULL",
      );
      expect(rows[0]?.live).toBe(1);
      const tokenOf = routes.conversationRuntime?.runtimeTokenOf;
      expect(await tokenOf?.(dropped)).toBeNull();
      expect(await tokenOf?.(current)).toMatchObject({ origin: "env" });
    } finally {
      await client.close();
    }
  });
});

describe("taking up the environment's bearers at start", () => {
  test("logs counts, warns of a bearer still revoked, and never logs a bearer or its hash", async () => {
    const first = bearer();
    const second = bearer();
    const store = createMemoryConversationRuntimeTokenStore();
    const sink = new MemoryLogSink();
    const logger = new StructuredLogger({ sinks: [sink] });
    await adoptEnvRuntimeTokens(store, configOf([first]), logger);
    await adoptEnvRuntimeTokens(store, configOf([second]), logger);
    await adoptEnvRuntimeTokens(store, configOf([second, first]), logger);
    // An operator's revoke, which the memory store cannot make.
    const revokedByOperator = {
      adoptEnv: async () => ({
        adopted: 0,
        revoked: 0,
        restored: 0,
        stillRevoked: 1,
      }),
    };
    await adoptEnvRuntimeTokens(revokedByOperator, configOf([first]), logger);
    expect(
      sink.records.map((record) => [
        record.level,
        record.message,
        record.fields,
      ]),
    ).toEqual([
      [
        "info",
        "conversation_runtime.env_tokens_adopted",
        { adopted: 1, revoked: 0, restored: 0 },
      ],
      [
        "info",
        "conversation_runtime.env_tokens_adopted",
        { adopted: 1, revoked: 1, restored: 0 },
      ],
      [
        "info",
        "conversation_runtime.env_tokens_adopted",
        { adopted: 0, revoked: 0, restored: 1 },
      ],
      [
        "info",
        "conversation_runtime.env_tokens_adopted",
        { adopted: 0, revoked: 0, restored: 0 },
      ],
      [
        "warn",
        "conversation_runtime.env_token_revoked",
        {
          count: 1,
          reason:
            "환경 변수의 runtime 토큰 가운데 운영자나 서버가 까닭을 적어 거둔 것이 있어 그 값은 계속 거절합니다",
        },
      ],
    ]);
    const written = JSON.stringify(sink.records);
    for (const value of [first, second]) {
      expect(written).not.toContain(value);
      expect(written).not.toContain(
        Buffer.from(hashToken(value)).toString("hex"),
      );
    }
  });
});

describe("a token taken back is refused by every API process at its next call", () => {
  test("B21 revoked through one API process, the other's next call is 403 with nothing cached", async () => {
    const client = await migratedPGlite();
    try {
      const db = drizzle(client, { schema }) as unknown as Database;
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
