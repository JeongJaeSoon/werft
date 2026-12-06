import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  CONVERSATION_SLOTS_DEFAULT,
  CONVERSATION_TURN_LEASE_MS,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_CALL_UNKNOWN_WARN_AT,
  derivedSecretKey,
  openWithKey,
  type QueuedConversationTurn,
  SecretKey,
} from "@werft-ai/platform";
import { conversationTurnQueueContract } from "@werft-ai/platform/testing/conversation-turn-queue";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresCallLedger } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import { conversationTurnQueueFixture } from "../testing/conversation-turn-queue.ts";
import { judgmentSlotFree } from "./conversation-slots.ts";
import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  createPostgresConversationTurnQueue,
} from "./conversation-turn-queue.ts";

const key = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

async function database() {
  const client = await migratedPGlite();
  return { client, db: drizzle(client, { schema }) as unknown as Database };
}

conversationTurnQueueContract("database (PGlite)", async () => {
  const { db } = await database();
  const fixture = await conversationTurnQueueFixture(db);
  return {
    queue: createPostgresConversationTurnQueue(db, key()),
    turn: fixture.turn,
  };
});

describe("the conversation turn queue in the database (0355)", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-11-24T00:00:00.000Z");
  const entry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called" as const,
    requester: { kind: "user" as const, id: "U0QUEUE" },
    takeBy: new Date(now.getTime() + 30_000),
    now,
  });

  test("is durable, so turns may be dispatched over it", async () => {
    const { db } = await database();
    expect(createPostgresConversationTurnQueue(db, key()).durable).toBe(true);
  }, 60_000);

  test("holds the waiting turn sealed, and keeps its input alone once the turn is leased", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const secret = key();
    const queue = createPostgresConversationTurnQueue(db, secret);
    const turn = await fixture.turn();
    await queue.enqueue(turn, entry());

    const sealed = await client.query<{ ciphertext: Uint8Array }>(
      "SELECT turn_ciphertext AS ciphertext FROM conversation_turn_queue WHERE turn_id = $1",
      [turn.turn_id],
    );
    const stored = Buffer.from(sealed.rows[0]?.ciphertext ?? []).toString(
      "latin1",
    );
    expect(stored.length).toBeGreaterThan(0);
    // Neither the permit nor the context is there to read.
    if (turn.provider.auth.kind !== "egress_token") throw new Error("auth");
    expect(stored).not.toContain(turn.provider.auth.token);
    expect(stored).not.toContain(turn.fresh_input.text);

    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    });
    expect(taken?.provider).toEqual(turn.provider);
    // What stays while it runs is its input alone, for a task it may ask
    // for (v1-b/E3): never its permit.
    const kept = await client.query<{
      nonce: Uint8Array;
      ciphertext: Uint8Array;
    }>(
      "SELECT turn_nonce AS nonce, turn_ciphertext AS ciphertext FROM conversation_turn_queue WHERE turn_id = $1",
      [turn.turn_id],
    );
    const opened = openWithKey(
      derivedSecretKey(secret, "conversation-turn-queue"),
      Buffer.from(`conversation_turn_queue|${turn.turn_id}`, "utf8"),
      {
        nonce: Buffer.from(kept.rows[0]?.nonce ?? []),
        ciphertext: Buffer.from(kept.rows[0]?.ciphertext ?? []),
      },
    );
    expect(JSON.parse(opened)).toEqual({ input: turn.input });
    expect(opened).not.toContain(turn.provider.auth.token);
  }, 60_000);

  test("a leased turn an older image ends keeps no copy past the deadline", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const turn = await fixture.turn();
    await queue.enqueue(turn, entry());
    await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    });
    // An older image's lease-expired sweep, which clears no ciphertext.
    await client.query(
      `UPDATE conversation_turn_queue SET state = 'ended',
         outcome = '{"outcome":"failed","reason":"lease_expired"}'::jsonb,
         ended_at = now() WHERE turn_id = $1`,
      [turn.turn_id],
    );
    await queue.outcome(turn.turn_id, new Date(now.getTime() + 61 * 60_000));
    const left = await client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM conversation_turn_queue WHERE turn_nonce IS NOT NULL OR input_kept_until IS NOT NULL",
    );
    expect(left.rows[0]?.n).toBe("0");
  }, 60_000);

  test("a turn sealed under another key is ended as not taken, and the next one is still handed out", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const first = await fixture.turn();
    const second = await fixture.turn();
    await createPostgresConversationTurnQueue(db, key()).enqueue(
      first,
      entry(),
    );
    const queue = createPostgresConversationTurnQueue(db, key());
    await queue.enqueue(second, entry());

    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    });
    expect(taken?.turn_id).toBe(second.turn_id);
    expect(await queue.outcome(first.turn_id, now)).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
  }, 60_000);

  test("a forgotten turn's row keeps ids and times alone", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const turn = await fixture.turn();
    await queue.enqueue(turn, entry());
    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    });
    if (taken === null) throw new Error("not taken");
    await queue.report({
      turnId: turn.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "the answer" },
      now,
    });
    await queue.outcome(turn.turn_id, new Date(now.getTime() + 10 * 60_000));
    const rows = await client.query(
      "SELECT state, outcome, lease_id = $2 AS same_lease, turn_ciphertext FROM conversation_turn_queue WHERE turn_id = $1",
      [turn.turn_id, taken.lease_id],
    );
    expect(rows.rows).toEqual([
      {
        state: "forgotten",
        outcome: null,
        same_lease: true,
        turn_ciphertext: null,
      },
    ]);
  }, 60_000);

  test("a turn's row goes with the turn", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const turn = await fixture.turn();
    await queue.enqueue(turn, entry());
    await client.query("DELETE FROM conversation_turns WHERE id = $1", [
      turn.turn_id,
    ]);
    expect(await queue.outcome(turn.turn_id, now)).toBeNull();
  }, 60_000);

  test("tells its channel of a turn queued and of each turn's end, and of nothing else", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const told: string[] = [];
    await client.listen(CONVERSATION_TURN_QUEUE_CHANNEL, (payload) => {
      told.push(payload);
    });
    const lease = {
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    };

    const reported = await fixture.turn();
    const attempt = entry();
    await queue.enqueue(reported, attempt);
    // The same attempt again queues nothing, and tells nothing.
    expect(await queue.enqueue(await fixture.turn(reported), attempt)).toBe(
      "duplicate",
    );
    const taken = await queue.lease(lease);
    if (taken === null) throw new Error("not taken");
    // A lease is nobody's news: nothing waits for it.
    expect(told).toEqual(["queued"]);
    await queue.report({
      turnId: reported.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "answer" },
      now,
    });
    expect(told).toEqual(["queued", reported.turn_id]);

    const expired = await fixture.turn();
    await queue.enqueue(expired, entry());
    await queue.lease(lease);
    await queue.outcome(
      expired.turn_id,
      new Date(now.getTime() + CONVERSATION_TURN_LEASE_MS),
    );
    const untaken = await fixture.turn();
    await queue.enqueue(untaken, entry());
    await queue.outcome(untaken.turn_id, new Date(now.getTime() + 30_000));
    expect(told.slice(2)).toEqual([
      "queued",
      expired.turn_id,
      "queued",
      untaken.turn_id,
    ]);
  }, 60_000);

  test("wakes the Slack role once for each turn it ends, reported, run out of its lease or never taken, and for nothing else", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    const lease = {
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    };

    const reported = await fixture.turn();
    await queue.enqueue(reported, entry());
    const taken = await queue.lease(lease);
    if (taken === null) throw new Error("not taken");
    expect(woken).toEqual([]);
    const report = {
      turnId: reported.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed" as const, text: "answer" },
      now,
    };
    expect(await queue.report(report)).toBe("recorded");
    expect(woken).toEqual(["turn_ended"]);
    expect(await queue.report(report)).toBe("duplicate");
    expect(woken).toEqual(["turn_ended"]);

    const expired = await fixture.turn();
    await queue.enqueue(expired, entry());
    await queue.lease(lease);
    await queue.outcome(
      expired.turn_id,
      new Date(now.getTime() + CONVERSATION_TURN_LEASE_MS),
    );
    expect(woken).toEqual(["turn_ended", "turn_ended"]);
    const untaken = await fixture.turn();
    await queue.enqueue(untaken, entry());
    await queue.outcome(untaken.turn_id, new Date(now.getTime() + 30_000));
    expect(woken).toEqual(["turn_ended", "turn_ended", "turn_ended"]);
  }, 60_000);

  test("says when it next changes by time alone, and changes then and not before", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const at = (ms: number) => new Date(now.getTime() + ms);
    expect(await queue.nextTimedChange?.()).toBeNull();

    // A waiting turn of a free topic: its take time.
    const first = await fixture.turn();
    await queue.enqueue(first, entry());
    expect(await queue.nextTimedChange?.()).toEqual(at(30_000));

    // Out with a runtime: its lease's end. The one behind it has no time yet.
    const behind = await fixture.turn(first);
    await queue.enqueue(behind, entry());
    await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
      slots: CONVERSATION_SLOTS_DEFAULT,
    });
    const leaseEnd = CONVERSATION_TURN_LEASE_MS;
    expect(await queue.nextTimedChange?.()).toEqual(at(leaseEnd));
    expect(await queue.outcome(first.turn_id, at(leaseEnd - 1))).toBe(
      "pending",
    );
    expect(await queue.outcome(first.turn_id, at(leaseEnd))).toEqual({
      outcome: "failed",
      reason: "lease_expired",
    });

    // Freed, the one behind waits its take time again from then.
    expect(await queue.nextTimedChange?.()).toEqual(at(leaseEnd + 30_000));
    expect(await queue.outcome(behind.turn_id, at(leaseEnd + 30_000 - 1))).toBe(
      "pending",
    );
    expect(await queue.outcome(behind.turn_id, at(leaseEnd + 30_000))).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
    expect(await queue.nextTimedChange?.()).toBeNull();

    // A permit a whole lease no longer fits comes before the take time.
    const permitted = await fixture.turn();
    await queue.enqueue(permitted, {
      ...entry(),
      usableUntil: at(CONVERSATION_TURN_LEASE_MS + 10_000),
    });
    expect(await queue.nextTimedChange?.()).toEqual(at(10_001));
    expect(await queue.outcome(permitted.turn_id, at(10_000))).toBe("pending");
    expect(await queue.outcome(permitted.turn_id, at(10_001))).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
  }, 60_000);
});

describe("calls of unknown end take the installation's slots", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-11-24T00:00:00.000Z");
  const entry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called" as const,
    requester: { kind: "user" as const, id: "U0QUEUE" },
    takeBy: new Date(now.getTime() + 30_000),
    now,
  });
  const leaseOf = (slots: number) => ({
    runtimeId,
    now,
    leaseMs: CONVERSATION_TURN_LEASE_MS,
    slots,
  });

  // In flight past the exchange lease with no report, as markUnknown leaves
  // it: of `turn`, or of no turn.
  async function unknownCall(
    db: Database,
    of: QueuedConversationTurn,
    turn: "of_turn" | "no_turn",
  ) {
    const { scope } = of;
    const turnCall =
      turn === "of_turn"
        ? sql`${scope.conversation_id}::uuid, 'm2', ${`${crypto.randomUUID()}:m2`}, 1, ${of.turn_id}::uuid`
        : sql`NULL, NULL, NULL, NULL, NULL`;
    await db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, connection_id, path, model, max_tokens, max_request_bytes,
        state, exchange_id, expires_at, started_at, unknown_at,
        conversation_id, call_class, call_key, attempt, conversation_turn_id)
      VALUES (${crypto.randomUUID()}::uuid, ${scope.workspace_id}::uuid,
        ${scope.agent_id}::uuid, decode(md5(random()::text), 'hex'), 'none',
        'conn', '/v1/messages', 'claude-haiku-5', 1, 1, 'in_flight',
        ${crypto.randomUUID()}, now(), now() - interval '1 day', now(),
        ${turnCall})`);
  }
  const judgmentFree = (db: Database, slots: number) =>
    db.transaction((tx) =>
      judgmentSlotFree(tx, sql`${now.toISOString()}::timestamptz`, slots),
    );

  test("with every slot held by calls of unknown end, a turn and a judgment wait; a slot frees when one is settled", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const holder = await fixture.turn();
    await unknownCall(db, holder, "no_turn");
    await unknownCall(db, holder, "no_turn");
    await queue.enqueue(await fixture.turn(), entry());
    expect(await queue.lease(leaseOf(2))).toBeNull();
    expect(await judgmentFree(db, 2)).toBe(false);
    const resolveOne = () =>
      db.execute(sql`
        UPDATE conversation_calls SET state = 'resolved', ended_at = now()
        WHERE id = (SELECT id FROM conversation_calls
          WHERE state = 'in_flight' LIMIT 1)`);
    await resolveOne();
    // The called turn waiting takes the slot freed before a judgment does.
    expect(await judgmentFree(db, 2)).toBe(false);
    expect(await queue.lease(leaseOf(2))).not.toBeNull();
    await resolveOne();
    expect(await judgmentFree(db, 2)).toBe(true);
  }, 60_000);

  test("a turn's calls of unknown end are counted once, as its lease while it is leased and as one slot after it ends", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const first = await fixture.turn();
    await queue.enqueue(first, entry());
    const taken = await queue.lease(leaseOf(2));
    if (taken === null) throw new Error("not taken");
    await unknownCall(db, first, "of_turn");
    await unknownCall(db, first, "of_turn");
    // Leased, the turn is one slot, its calls in it.
    await queue.enqueue(await fixture.turn(), entry());
    expect(await queue.lease(leaseOf(2))).not.toBeNull();
    await queue.report({
      turnId: first.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "answer" },
      now,
    });
    // Ended, its two calls of unknown end hold one slot beside the other
    // turn's lease: every one of the two.
    await queue.enqueue(await fixture.turn(), entry());
    expect(await queue.lease(leaseOf(2))).toBeNull();
    expect(await queue.lease(leaseOf(3))).not.toBeNull();
  }, 60_000);

  test("calls of unknown end one to an agent fill every default slot, and the reconciler's count by agent warns of none", async () => {
    const { db } = await database();
    const queue = createPostgresConversationTurnQueue(db, key());
    for (let n = 0; n < CONVERSATION_SLOTS_DEFAULT; n++) {
      const fixture = await conversationTurnQueueFixture(db);
      await unknownCall(db, await fixture.turn(), "no_turn");
    }
    const fixture = await conversationTurnQueueFixture(db);
    await queue.enqueue(await fixture.turn(), entry());
    expect(await queue.lease(leaseOf(CONVERSATION_SLOTS_DEFAULT))).toBeNull();
    expect(await judgmentFree(db, CONVERSATION_SLOTS_DEFAULT)).toBe(false);
    expect(
      await createPostgresCallLedger(db).unknownByAgent({
        atLeast: CONVERSATION_CALL_UNKNOWN_WARN_AT,
        limit: 1_000,
      }),
    ).toEqual([]);
  }, 60_000);
});
