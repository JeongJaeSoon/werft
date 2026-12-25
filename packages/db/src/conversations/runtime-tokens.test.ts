import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationRuntimeTokenStore,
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

describe("an env token an older API left in the table", () => {
  test("opens nothing while live, and is taken back with no reason while an enrolled one stays", async () => {
    const store = await postgresStore();
    const left = hashToken(bearer());
    const enrolled = hashToken(bearer());
    await (client as PGlite).query(
      "INSERT INTO conversation_runtime_tokens (id, seat, token_hash, origin) VALUES ($1, 'default', $2, 'env')",
      [randomUUID(), left],
    );
    await store.enroll({
      tokenHash: enrolled,
      seat: "runtime-0",
      runtimeId: randomUUID(),
      via: { kind: "socket" },
      now: at(0),
    });
    expect(await store.byHash(left)).toBeNull();

    await store.revokeEnv(at(1));
    expect(await store.byHash(left)).toBeNull();
    expect(await store.byHash(enrolled)).not.toBeNull();
    const { rows } = await (client as PGlite).query(
      "SELECT origin, revoked_at, revoke_reason FROM conversation_runtime_tokens ORDER BY origin",
    );
    expect(rows).toEqual([
      { origin: "enrolled", revoked_at: null, revoke_reason: null },
      { origin: "env", revoked_at: at(1), revoke_reason: null },
    ]);
  });

  test("is not forgotten while a turn leased under it runs", async () => {
    client = await migratedPGlite();
    const db = drizzle(client, { schema }) as unknown as Database;
    const queue = createPostgresConversationTurnQueue(
      db,
      SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
    );
    const store = createPostgresConversationRuntimeTokenStore(db, {
      endHeldByTokenIn: queue.endHeldByTokenIn,
    });
    const fixture = await conversationTurnQueueFixture(db);
    const left = await fixture.token("default", "env");
    await queue.enqueue(await fixture.turn(), {
      inputId: conversationInputIdSchema.parse(randomUUID()),
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: "U0TOKEN" },
      takeBy: at(1),
      now: at(0),
    });
    const turn = await queue.lease({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      now: at(0),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      token: left,
    });
    expect(turn).not.toBeNull();
    await store.revokeEnv(at(0));
    const remove = () =>
      store.remove({
        id: left.id,
        audit: {
          userId: randomUUID(),
          workspaceId: randomUUID(),
          receiptId: randomUUID(),
          requestId: randomUUID(),
        },
      });
    expect(await remove()).toEqual({ outcome: "holds_turns" });
    await queue.endHeldByToken({ tokenId: left.id, now: at(0) });
    expect(await remove()).toMatchObject({ outcome: "removed" });
  });
});

describe("the runtime token table", () => {
  test("B11 keeps a token's hash and never its text, in exactly these columns", async () => {
    const store = await postgresStore();
    const current = bearer();
    await store.enroll({
      tokenHash: hashToken(current),
      seat: "runtime-0",
      runtimeId: randomUUID(),
      via: { kind: "socket" },
      now: at(0),
    });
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
