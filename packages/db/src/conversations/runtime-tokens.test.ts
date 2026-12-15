import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationRuntimeTokenStore,
  createMemoryConversationRuntimeTokenStore,
  hashToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { createPostgresConversationRuntimeTokenStore } from "./runtime-tokens.ts";

const bearer = () => ["runtime", "bearer", randomUUID()].join("-");
const at = (minute: number) => new Date(Date.UTC(2026, 11, 16, 9, minute));

let client: PGlite | undefined;

async function postgresStore(): Promise<ConversationRuntimeTokenStore> {
  client = await migratedPGlite();
  return createPostgresConversationRuntimeTokenStore(
    drizzle(client, { schema }) as unknown as Database,
  );
}

afterEach(async () => {
  await client?.close();
  client = undefined;
});

for (const [kind, make] of [
  ["postgres", postgresStore],
  ["memory", async () => createMemoryConversationRuntimeTokenStore()],
] as const) {
  describe(`runtime tokens from the API's environment (${kind})`, () => {
    let store: ConversationRuntimeTokenStore;
    beforeEach(async () => {
      store = await make();
    });

    test("a bearer the environment names is the default seat's env token", async () => {
      const current = bearer();
      expect(await store.adoptEnv([hashToken(current)], at(0))).toEqual({
        adopted: 1,
        revoked: 0,
        stillRevoked: 0,
      });
      const token = await store.byHash(hashToken(current));
      expect(token).toEqual({
        id: expect.any(String),
        seat: "default",
        origin: "env",
      });
      expect(await store.byHash(hashToken(bearer()))).toBeNull();
    });

    test("an API started twice on the same bearers keeps one token for each", async () => {
      const current = bearer();
      const previous = bearer();
      const hashes = [hashToken(current), hashToken(previous)];
      await store.adoptEnv(hashes, at(0));
      const first = await store.byHash(hashToken(current));
      expect(await store.adoptEnv(hashes, at(1))).toEqual({
        adopted: 0,
        revoked: 0,
        stillRevoked: 0,
      });
      expect(await store.byHash(hashToken(current))).toEqual(first);
      if (client !== undefined) {
        const rows = await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM conversation_runtime_tokens",
        );
        expect(rows.rows[0]?.n).toBe(2);
      }
    });

    test("a bearer the environment no longer names is refused once the API starts again", async () => {
      const current = bearer();
      const previous = bearer();
      await store.adoptEnv([hashToken(current), hashToken(previous)], at(0));
      expect(await store.adoptEnv([hashToken(current)], at(1))).toEqual({
        adopted: 0,
        revoked: 1,
        stillRevoked: 0,
      });
      expect(await store.byHash(hashToken(previous))).toBeNull();
      expect(await store.byHash(hashToken(current))).not.toBeNull();
    });

    test("a revoked env bearer stays refused when the environment names it again", async () => {
      const first = bearer();
      const second = bearer();
      await store.adoptEnv([hashToken(first)], at(0));
      await store.adoptEnv([hashToken(second)], at(1));
      expect(
        await store.adoptEnv([hashToken(first), hashToken(second)], at(2)),
      ).toEqual({ adopted: 0, revoked: 0, stillRevoked: 1 });
      expect(await store.byHash(hashToken(first))).toBeNull();
      expect(await store.byHash(hashToken(second))).not.toBeNull();
    });
  });
}

describe("the runtime token table", () => {
  test("B11 keeps a token's hash and never its text, in exactly these columns", async () => {
    const store = await postgresStore();
    const current = bearer();
    await store.adoptEnv([hashToken(current)], at(0));
    const { rows } = await (client as PGlite).query<Record<string, unknown>>(
      "SELECT * FROM conversation_runtime_tokens",
    );
    expect(rows).toHaveLength(1);
    const row = rows[0] ?? {};
    expect(Object.keys(row)).toEqual([
      "id",
      "seat",
      "token_hash",
      "origin",
      "enrolled_via",
      "pod_uid",
      "runtime_id",
      "created_at",
      "first_used_at",
      "turns_at_once",
      "reported_at",
      "revoked_at",
      "revoke_reason",
    ]);
    expect(Buffer.from(row.token_hash as Uint8Array)).toEqual(
      Buffer.from(hashToken(current)),
    );
    const texts = Object.values(row).map((value) =>
      value instanceof Uint8Array
        ? [
            Buffer.from(value).toString("utf8"),
            Buffer.from(value).toString("hex"),
          ].join(" ")
        : String(value),
    );
    expect(texts.filter((text) => text.includes(current))).toEqual([]);
  });

  test("an enrolled token names its route and process, a Pod uid only from Kubernetes, and a reason only once revoked", async () => {
    await postgresStore();
    const db = client as PGlite;
    const insert = (columns: string, values: string) =>
      db
        .query(
          `INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin, ${columns}) VALUES ('${randomUUID()}', 'werft-conversation-runtime-0', decode(md5('${randomUUID()}'), 'hex'), ${values})`,
        )
        .then(
          () => "kept",
          (error: Error) =>
            /conversation_runtime_tokens_\w+_check/.exec(error.message)?.[0] ??
            error.message,
        );
    const process = `'${randomUUID()}'`;
    const pod = `'${randomUUID()}'`;
    expect(
      await Promise.all([
        insert(
          "enrolled_via, pod_uid, runtime_id",
          `'enrolled', 'kubernetes', ${pod}, ${process}`,
        ),
        insert("enrolled_via, runtime_id", `'enrolled', 'socket', ${process}`),
        insert("revoked_at, revoke_reason", `'env', now(), NULL`),
        insert("runtime_id", `'enrolled', ${process}`),
        insert("enrolled_via", `'enrolled', 'socket'`),
        insert("enrolled_via, runtime_id", `'env', 'socket', ${process}`),
        insert("runtime_id", `'env', ${process}`),
        insert("enrolled_via, runtime_id", `'issued', 'socket', ${process}`),
        insert(
          "enrolled_via, runtime_id",
          `'enrolled', 'kubernetes', ${process}`,
        ),
        insert(
          "enrolled_via, pod_uid, runtime_id",
          `'enrolled', 'socket', ${pod}, ${process}`,
        ),
        insert("pod_uid", `'env', ${pod}`),
        insert("revoke_reason", `'env', 'operator'`),
        insert("revoked_at, revoke_reason", `'env', now(), 'expired'`),
      ]),
    ).toEqual([
      "kept",
      "kept",
      "kept",
      "conversation_runtime_tokens_origin_check",
      "conversation_runtime_tokens_origin_check",
      "conversation_runtime_tokens_origin_check",
      "conversation_runtime_tokens_origin_check",
      "conversation_runtime_tokens_origin_check",
      "conversation_runtime_tokens_enrolled_via_check",
      "conversation_runtime_tokens_enrolled_via_check",
      "conversation_runtime_tokens_enrolled_via_check",
      "conversation_runtime_tokens_revoke_reason_check",
      "conversation_runtime_tokens_revoke_reason_check",
    ]);
  });
});
