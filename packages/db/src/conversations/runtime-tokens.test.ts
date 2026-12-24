import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationRuntimeTokenStore,
  createMemoryConversationRuntimeTokenStore,
  hashToken,
  SecretKey,
} from "@werft-ai/platform";
import { conversationRuntimeTokenContract } from "@werft-ai/platform/testing/conversation-runtime-tokens";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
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

conversationRuntimeTokenContract("database (PGlite)", async () => {
  client = await migratedPGlite();
  const db = drizzle(client, { schema }) as unknown as Database;
  const queue = createPostgresConversationTurnQueue(
    db,
    SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
  );
  const fixture = await conversationTurnQueueFixture(db);
  return {
    queue,
    tokens: createPostgresConversationRuntimeTokenStore(db, {
      endHeldByTokenIn: queue.endHeldByTokenIn,
    }),
    turn: () => fixture.turn(),
  };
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
        restored: 0,
        stillRevoked: 0,
      });
      const token = await store.byHash(hashToken(current));
      expect(token).toEqual({
        id: expect.any(String),
        seat: "default",
        origin: "env",
        runtimeId: null,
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
        restored: 0,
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
        restored: 0,
        stillRevoked: 0,
      });
      expect(await store.byHash(hashToken(previous))).toBeNull();
      expect(await store.byHash(hashToken(current))).not.toBeNull();
    });

    test("S1 a rotation's next bearer, dropped by an old replica's restart, is live again once every API names it", async () => {
      const next = bearer();
      const old = bearer();
      await store.adoptEnv([hashToken(old)], at(0));
      await store.adoptEnv([hashToken(next), hashToken(old)], at(1));
      const before = await store.byHash(hashToken(next));
      // A replica still on the old values starts in the middle of the rotation.
      await store.adoptEnv([hashToken(old)], at(2));
      expect(await store.byHash(hashToken(next))).toBeNull();
      expect(
        await store.adoptEnv([hashToken(next), hashToken(old)], at(3)),
      ).toEqual({ adopted: 0, revoked: 0, restored: 1, stillRevoked: 0 });
      expect(await store.byHash(hashToken(next))).toEqual(before);
      expect(await store.byHash(hashToken(old))).not.toBeNull();
    });

    test("S2 the real bearer, dropped by one start on a mistyped value, is live again once the value is fixed", async () => {
      const real = bearer();
      const typo = `${real.slice(0, -1)}X`;
      await store.adoptEnv([hashToken(real)], at(0));
      expect(await store.adoptEnv([hashToken(typo)], at(1))).toEqual({
        adopted: 1,
        revoked: 1,
        restored: 0,
        stillRevoked: 0,
      });
      expect(await store.byHash(hashToken(real))).toBeNull();
      expect(await store.adoptEnv([hashToken(real)], at(2))).toEqual({
        adopted: 0,
        revoked: 1,
        restored: 1,
        stillRevoked: 0,
      });
      expect(await store.byHash(hashToken(real))).not.toBeNull();
      expect(await store.byHash(hashToken(typo))).toBeNull();
    });
  });
}

describe("an env token revoked for a reason", () => {
  test("a revoked env bearer stays refused when the environment names it again, whatever the reason it was revoked for", async () => {
    const store = await postgresStore();
    const db = client as PGlite;
    const reasons = ["operator", "misuse", "reenrolled", "left"] as const;
    const bearers = reasons.map(() => bearer());
    const hashes = bearers.map((value) => hashToken(value));
    await store.adoptEnv(hashes, at(0));
    for (const [index, reason] of reasons.entries()) {
      await db.query(
        "UPDATE conversation_runtime_tokens SET revoked_at = now(), revoke_reason = $1 WHERE token_hash = $2",
        [reason, hashes[index]],
      );
    }
    expect(await store.adoptEnv(hashes, at(1))).toEqual({
      adopted: 0,
      revoked: 0,
      restored: 0,
      stillRevoked: 4,
    });
    for (const hash of hashes) {
      expect(await store.byHash(hash)).toBeNull();
    }
  });

  test("one dropped from the environment, then revoked by an operator, stays refused when named again", async () => {
    const store = await postgresStore();
    const dropped = bearer();
    const kept = bearer();
    await store.adoptEnv([hashToken(dropped), hashToken(kept)], at(0));
    await store.adoptEnv([hashToken(kept)], at(1));
    await (client as PGlite).query(
      "UPDATE conversation_runtime_tokens SET revoke_reason = 'operator' WHERE token_hash = $1",
      [hashToken(dropped)],
    );
    expect(
      await store.adoptEnv([hashToken(dropped), hashToken(kept)], at(2)),
    ).toEqual({ adopted: 0, revoked: 0, restored: 0, stillRevoked: 1 });
    expect(await store.byHash(hashToken(dropped))).toBeNull();
    expect(await store.byHash(hashToken(kept))).not.toBeNull();
  });
});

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
          `INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin, ${columns}) VALUES ('${randomUUID()}', 'werft-conversation-runtime-${randomUUID()}', decode(md5('${randomUUID()}'), 'hex'), ${values})`,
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

  test("a seat keeps one live enrolled token, whatever writes the row", async () => {
    await postgresStore();
    const db = client as PGlite;
    const seat = `werft-conversation-runtime-${randomUUID()}`;
    const insert = (revoked: string) =>
      db
        .query(
          `INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin, enrolled_via, runtime_id, revoked_at) VALUES ('${randomUUID()}', '${seat}', decode(md5('${randomUUID()}'), 'hex'), 'enrolled', 'socket', '${randomUUID()}', ${revoked})`,
        )
        .then(
          () => "kept",
          (error: Error) =>
            /conversation_runtime_tokens_\w+_uniq/.exec(error.message)?.[0] ??
            error.message,
        );
    expect(await insert("NULL")).toBe("kept");
    expect(await insert("NULL")).toBe(
      "conversation_runtime_tokens_live_seat_uniq",
    );
    expect(await insert("now()")).toBe("kept");
  });

  test("B25 an enrolled token and an admin's receipts keep its id and seat, never its text or hash", async () => {
    const store = await postgresStore();
    const db = client as PGlite;
    const text = bearer();
    const hash = hashToken(text);
    const enrolled = await store.enroll({
      tokenHash: hash,
      seat: "werft-conversation-runtime-0",
      runtimeId: randomUUID(),
      via: { kind: "kubernetes", podUid: randomUUID() },
      now: at(0),
    });
    if (enrolled.outcome !== "enrolled") throw new Error(enrolled.outcome);
    const audit = () => ({
      userId: randomUUID(),
      workspaceId: randomUUID(),
      receiptId: randomUUID(),
      requestId: randomUUID(),
    });
    const revoking = audit();
    await store.revoke({
      id: enrolled.token.id,
      reason: "operator",
      now: at(1),
      audit: revoking,
    });
    const { rows: kept } = await db.query<Record<string, unknown>>(
      "SELECT * FROM conversation_runtime_tokens",
    );
    const deleting = audit();
    expect(
      await store.remove({ id: enrolled.token.id, audit: deleting }),
    ).toMatchObject({ outcome: "removed" });

    const { rows: receipts } = await db.query<Record<string, unknown>>(
      "SELECT id, owner_id, operation, status, target_ref, result, actor FROM receipts ORDER BY created_at, operation DESC",
    );
    expect(receipts).toEqual([
      {
        id: revoking.receiptId,
        owner_id: revoking.workspaceId,
        operation: "revoke_conversation_runtime_token",
        status: "succeeded",
        target_ref: {
          resource: { kind: "workspace", id: revoking.workspaceId },
          workspace_id: revoking.workspaceId,
        },
        result: {
          token_id: enrolled.token.id,
          seat: "werft-conversation-runtime-0",
          ended_turn_ids: [],
        },
        actor: {
          principal: { kind: "user", id: revoking.userId },
          actor_user_id: revoking.userId,
          agent_id: null,
        },
      },
      {
        id: deleting.receiptId,
        owner_id: deleting.workspaceId,
        operation: "delete_conversation_runtime_token",
        status: "succeeded",
        target_ref: {
          resource: { kind: "workspace", id: deleting.workspaceId },
          workspace_id: deleting.workspaceId,
        },
        result: {
          token_id: enrolled.token.id,
          seat: "werft-conversation-runtime-0",
        },
        actor: {
          principal: { kind: "user", id: deleting.userId },
          actor_user_id: deleting.userId,
          agent_id: null,
        },
      },
    ]);
    // What no person did is in every workspace's record, with no actor.
    await db.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'ws-runtime', 'ws')",
      [deleting.workspaceId],
    );
    await store.enroll({
      tokenHash: hashToken(bearer()),
      seat: "werft-conversation-runtime-1",
      runtimeId: randomUUID(),
      via: { kind: "kubernetes", podUid: randomUUID() },
      now: at(2),
    });
    await store.forgetSilent(at(3));
    const { rows: system } = await db.query<Record<string, unknown>>(
      "SELECT owner_id, operation, actor FROM receipts WHERE actor IS NULL ORDER BY operation",
    );
    expect(system).toEqual([
      {
        owner_id: deleting.workspaceId,
        operation: "enroll_conversation_runtime_token",
        actor: null,
      },
      {
        owner_id: deleting.workspaceId,
        operation: "expire_conversation_runtime_token",
        actor: null,
      },
    ]);

    // Everything kept but the hash column itself, as text.
    const written = JSON.stringify([
      receipts,
      kept.map(({ token_hash: _hash, ...row }) => row),
    ]);
    expect(written).not.toContain(text);
    expect(written).not.toContain(Buffer.from(hash).toString("hex"));
    expect(written).not.toContain(Buffer.from(hash).toString("base64"));
    expect(Buffer.from(kept[0]?.token_hash as Uint8Array)).toEqual(
      Buffer.from(hash),
    );
  });
});
