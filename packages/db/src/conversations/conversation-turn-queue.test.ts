import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  CONVERSATION_CALL_UNKNOWN_WARN_AT,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  conversationCallReserve,
  createM1Judge,
  derivedSecretKey,
  fitContext,
  hashConversationCallToken,
  JUDGMENT_BATCH_DEADLINE_MS,
  openWithKey,
  type QueuedConversationTurn,
  runReplyJudgments,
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
import { createPostgresM1JudgmentStore } from "../surface/m1-judgments.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import {
  conversationTurnQueueFixture,
  heldReply,
} from "../testing/conversation-turn-queue.ts";
import {
  allowGuests,
  linkSlackAccount,
  withGuestUseOpen,
} from "../testing/linked-slack.ts";
import { idOf, person } from "../testing/people.ts";
import { staleOverheardTurnScene } from "../testing/stale-overheard-turn.ts";
import { issueTurnPermit } from "../testing/turn-permit.ts";
import {
  endUnstartedAgentTurns,
  stopChannelConversationTurns,
} from "./channel-turn-stops.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import {
  CONVERSATION_TURN_QUEUE_CHANNEL,
  createPostgresConversationTurnQueue,
} from "./conversation-turn-queue.ts";
import {
  JUDGMENT_BUFFER_TTL_MS,
  purgeJudgmentBuffer,
} from "./judgment-buffer.ts";
import { createPostgresChannelReadStore } from "./turn-channel-reads.ts";

const key = () =>
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

const opened: PGlite[] = [];
afterEach(async () => {
  for (const client of opened.splice(0)) await client.close();
});

async function database() {
  const client = await migratedPGlite();
  opened.push(client);
  return { client, db: drizzle(client, { schema }) as unknown as Database };
}

conversationTurnQueueContract("database (PGlite)", async () => {
  const { db } = await database();
  const fixture = await conversationTurnQueueFixture(db);
  return {
    queue: createPostgresConversationTurnQueue(db, key()),
    turn: fixture.turn,
    token: fixture.token,
    asked: fixture.asked,
    takeBack: fixture.takeBack,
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

  test("two API processes answer the same runtime report, whichever one the runtime asked", async () => {
    const { db } = await database();
    const first = createPostgresConversationTurnQueue(db, key());
    const second = createPostgresConversationTurnQueue(db, key());
    expect(await second.runtimeReport()).toBeNull();

    await first.reportRuntime({
      turnsAtOnce: 30,
      reportedAt: new Date("2026-12-08T03:00:00.000Z"),
    });
    expect(await second.runtimeReport()).toEqual({
      turnsAtOnce: 30,
      reportedAt: new Date("2026-12-08T03:00:00.000Z"),
    });
    await second.reportRuntime({
      turnsAtOnce: 8,
      reportedAt: new Date("2026-12-08T03:00:20.000Z"),
    });
    expect(await first.runtimeReport()).toEqual({
      turnsAtOnce: 8,
      reportedAt: new Date("2026-12-08T03:00:20.000Z"),
    });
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
    });
    expect(taken?.provider).toEqual(turn.provider);
    // What stays while it runs is its input alone, for a task it may ask
    // for: never its permit.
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

  test("a guest's queued turns, from Slack or the console, end unrun with their input gone, whatever the workspace stored; a member's goes out, and with guest use open so do a guest's", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const asked = async (kind: "guest" | "member", from: "slack" | "web") => {
      const turn = await fixture.turn();
      const { workspace_id: workspaceId, agent_id: agentId } = turn.scope;
      if (from === "slack") {
        await client.query(
          "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
          [
            turn.turn_id,
            JSON.stringify({ subject: { surface: { slack_user_kind: kind } } }),
          ],
        );
      } else {
        const userId = idOf(await person(db, workspaceId, "member"));
        await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
        await client.query(
          "UPDATE conversation_turns SET requester_id = $2 WHERE id = $1",
          [turn.turn_id, userId],
        );
      }
      await allowGuests(db, workspaceId, true);
      await queue.enqueue(turn, entry());
      return turn.turn_id;
    };
    const lease = async () =>
      (
        await queue.lease({
          runtimeId,
          now,
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        })
      )?.turn_id ?? null;

    const guests = [await asked("guest", "slack"), await asked("guest", "web")];
    const members = [
      await asked("member", "slack"),
      await asked("member", "web"),
    ];
    expect([await lease(), await lease(), await lease()]).toEqual([
      ...members,
      null,
    ]);
    for (const turnId of guests) {
      expect(await queue.outcome(turnId, now)).toEqual({
        outcome: "failed",
        reason: "rollout_lowered",
      });
      expect(
        (
          await client.query(
            `SELECT turn_ciphertext, input_kept_until
             FROM conversation_turn_queue WHERE turn_id = $1`,
            [turnId],
          )
        ).rows,
      ).toEqual([{ turn_ciphertext: null, input_kept_until: null }]);
    }

    await withGuestUseOpen(async () => {
      const letIn = [
        await asked("guest", "slack"),
        await asked("guest", "web"),
      ];
      expect([await lease(), await lease()]).toEqual(letIn);
    });
  }, 60_000);

  test("a queued reminder goes by whom it is for: a member's goes out, and a guest's only while guest use is open", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const reminder = async (
      kind: "guest" | "member",
      by: "arming turn" | "first asker" | "first asker, who linked nothing",
    ) => {
      const armed = await fixture.turn();
      const { workspace_id: workspaceId, agent_id: agentId } = armed.scope;
      const userId = idOf(await person(db, workspaceId, "member"));
      let asker = { kind: "user", id: userId };
      if (by !== "arming turn") {
        await linkSlackAccount(db, { workspaceId, agentId, userId, kind });
      }
      if (by === "first asker, who linked nothing") {
        const { rows } = await client.query<{ external_user_id: string }>(
          "DELETE FROM linked_accounts WHERE user_id = $1 RETURNING external_user_id",
          [userId],
        );
        asker = { kind: "slack_user", id: rows[0]?.external_user_id as string };
      }
      await client.query(
        `UPDATE conversation_turns
         SET state = 'no_decision', ended_at = now(),
           end_reason = 'interrupted', slack_subject = $2::jsonb
         WHERE id = $1`,
        [
          armed.turn_id,
          JSON.stringify({
            subject: {
              surface: {
                slack_user_kind: by === "arming turn" ? kind : "member",
              },
            },
          }),
        ],
      );
      const woken = await fixture.turn(armed);
      await client.query(
        `UPDATE conversation_turns
         SET requester_kind = 'agent', requester_id = agent_id::text
         WHERE id = $1`,
        [woken.turn_id],
      );
      await client.query(
        `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
           conversation_id, topic_id, armed_turn_id, asked_by_kind,
           asked_by_id, source_ts, due_at, state, woken_turn_id, ended_at)
         SELECT $1, workspace_id, agent_id, conversation_id, topic_id, $2,
           $5, $3, '1700000000.000001', now() + interval '1 minute',
           'woken', id, now()
         FROM conversation_turns WHERE id = $4`,
        [
          crypto.randomUUID(),
          armed.turn_id,
          asker.id,
          woken.turn_id,
          asker.kind,
        ],
      );
      await allowGuests(db, workspaceId, true);
      await queue.enqueue(woken, entry());
      return woken.turn_id;
    };
    const lease = async () =>
      (
        await queue.lease({
          runtimeId,
          now,
          leaseMs: CONVERSATION_TURN_LEASE_MS,
        })
      )?.turn_id ?? null;

    for (const by of [
      "arming turn",
      "first asker",
      "first asker, who linked nothing",
    ] as const) {
      const guests = await reminder("guest", by);
      const members = await reminder("member", by);
      expect([await lease(), await lease()], by).toEqual([members, null]);
      expect(await queue.outcome(guests, now)).toEqual({
        outcome: "failed",
        reason: "rollout_lowered",
      });
      const letIn = await reminder("guest", by);
      expect(await withGuestUseOpen(lease), by).toBe(letIn);
    }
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

  test("[보안] what a turn may search with is handed to no runtime, and is gone once the turn ends, however it does", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const reads = createPostgresChannelReadStore(db);
    const pass = `pass-${crypto.randomUUID()}`;
    const lease = { runtimeId, now, leaseMs: CONVERSATION_TURN_LEASE_MS };
    const queued = async () => {
      const turn = await fixture.turn();
      await queue.enqueue(turn, { ...entry(), searchPass: pass });
      return turn;
    };
    const held = async (turnId: string) =>
      (
        await client.query<{ held: boolean }>(
          "SELECT strpos(q::text, $2) > 0 AS held FROM conversation_turn_queue q WHERE turn_id = $1",
          [turnId, pass],
        )
      ).rows[0]?.held;

    const reported = await queued();
    expect(
      (await reads.searchOf({ turnId: reported.turn_id })).pass,
    ).toBeNull();
    const taken = await queue.lease(lease);
    if (taken === null) throw new Error("not taken");
    expect(JSON.stringify(taken)).not.toContain(pass);
    expect((await reads.searchOf({ turnId: reported.turn_id })).pass).toBe(
      pass,
    );
    await queue.report({
      turnId: reported.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "the answer" },
      now,
    });
    expect(await held(reported.turn_id)).toBe(false);

    const expired = await queued();
    await queue.lease(lease);
    expect(await held(expired.turn_id)).toBe(true);
    await queue.outcome(
      expired.turn_id,
      new Date(now.getTime() + CONVERSATION_TURN_LEASE_MS),
    );
    expect(await held(expired.turn_id)).toBe(false);

    const untaken = await queued();
    await queue.outcome(untaken.turn_id, new Date(now.getTime() + 30_000));
    expect(await held(untaken.turn_id)).toBe(false);

    const lowered = await queued();
    await endUnstartedAgentTurns(db, lowered.scope.agent_id, "rollout_lowered");
    expect(await held(lowered.turn_id)).toBe(false);

    const stopped = await queued();
    await queue.lease(lease);
    await stopChannelConversationTurns(
      db,
      {
        workspaceId: stopped.scope.workspace_id,
        agentId: stopped.scope.agent_id,
        channelId: "C0QUEUE",
      },
      sql`${"T0QUEUE"}`,
    );
    expect(await held(stopped.turn_id)).toBe(false);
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

    // A turn's leaseBy, past which it is not handed out, comes before the
    // take time.
    const fresh = await fixture.turn();
    await queue.enqueue(fresh, { ...entry(), leaseBy: at(10_000) });
    expect(await queue.nextTimedChange?.()).toEqual(at(10_001));
    expect(await queue.outcome(fresh.turn_id, at(10_000))).toBe("pending");
    expect(await queue.outcome(fresh.turn_id, at(10_001))).toEqual({
      outcome: "failed",
      reason: "stale",
    });
  }, 60_000);
});

const MODEL = "claude-haiku-4-5";
const LIMITS = { model: MODEL, maxTokens: 256, maxRequestBytes: 4_096 };

// A turn with a permit, of the topic of `beside`, not queued here.
async function permitted(
  db: Database,
  beside: QueuedConversationTurn,
  ttlMs: number,
) {
  const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
  const plain = `${CONVERSATION_TURN_PERMIT_TOKEN_PREFIX}${crypto.randomUUID()}`;
  const issued = await issueTurnPermit(db, {
    turnId,
    tokenHash: hashConversationCallToken(plain),
    workspaceId: beside.scope.workspace_id,
    agentId: beside.scope.agent_id,
    conversationId: beside.scope.conversation_id,
    topicId: beside.scope.topic_id,
    releaseId: null,
    connectionId: "conn-messages",
    path: "/v1/messages",
    ...LIMITS,
    callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
    ttlMs,
  });
  if (issued.outcome !== "issued") throw new Error(issued.outcome);
  return { turn: { ...beside, turn_id: turnId }, plain };
}

describe("a turn that waits for a place another holds", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-11-24T00:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  const entry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called" as const,
    requester: { kind: "user" as const, id: "U0PLACE" },
    takeBy: at(30_000),
    now,
  });
  const leaseAt = (
    queue: ReturnType<typeof createPostgresConversationTurnQueue>,
    ms: number,
  ) =>
    queue.lease({
      runtimeId,
      now: at(ms),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });

  test("a turn whose permit ran out while it waited runs all the same: its lease sets the permit to the lease's end", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    // Written for a wait far shorter than the one it has.
    const { turn } = await permitted(db, await fixture.turn(), 1);
    const started = new Date();
    await queue.enqueue(turn, {
      ...entry(),
      takeBy: new Date(started.getTime() + 30_000),
      now: started,
    });
    await Bun.sleep(20);

    const leasedAt = new Date();
    const taken = await queue.lease({
      runtimeId,
      now: leasedAt,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    const permit = await client.query<{ expires_at: Date; lapsed: boolean }>(
      "SELECT expires_at, expires_at <= now() AS lapsed FROM conversation_turn_permits WHERE turn_id = $1",
      [turn.turn_id],
    );

    expect(taken?.turn_id).toBe(turn.turn_id);
    expect(permit.rows).toEqual([
      {
        expires_at: new Date(leasedAt.getTime() + CONVERSATION_TURN_LEASE_MS),
        lapsed: false,
      },
    ]);
  }, 60_000);

  test("a turn of a topic with a call still in progress waits in the queue past its take time while a runtime asks, and is handed out once that call is over", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const calls = createPostgresConversationCalls(db);
    const base = await fixture.turn();
    // An earlier turn of the topic, over as far as the queue knows, whose
    // call the provider has not finished.
    const earlier = await permitted(db, base, 180_000);
    const exchangeId = crypto.randomUUID();
    const callId = conversationCallIdSchema.parse(crypto.randomUUID());
    const granted = await calls.authorizeTurnCallAtomic({
      tokenHash: hashConversationCallToken(earlier.plain),
      exchangeId,
      callId,
      reserveFor: () => ({
        reserve: conversationCallReserve(LIMITS),
        unmetered: false,
        pricedBy: "table",
      }),
    });
    expect(granted.outcome).toBe("ok");
    const waiting = await fixture.turn(base);
    const other = await fixture.turn();
    await queue.enqueue(waiting, entry());
    await queue.enqueue(other, entry());

    // The topic's place is taken: the other topic's turn goes, this one waits.
    expect((await leaseAt(queue, 0))?.turn_id).toBe(other.turn_id);
    for (const ms of [20_000, 40_000, 60_000]) {
      expect([ms, await leaseAt(queue, ms)]).toEqual([ms, null]);
      expect([ms, await queue.outcome(waiting.turn_id, at(ms))]).toEqual([
        ms,
        "pending",
      ]);
    }
    const settled = await calls.settleAtomic({
      callId,
      exchangeId,
      usage: {
        model: MODEL,
        inputTokens: 900,
        outputTokens: 40,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 0,
        speed: "standard",
        inferenceGeo: "unknown",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: false,
      },
      priceFor: () => ({ costUsd: 0.0021, pricedBy: "table" }),
    });
    expect(settled.outcome).toBe("settled");

    expect((await leaseAt(queue, 61_000))?.turn_id).toBe(waiting.turn_id);
  }, 60_000);

  const claimedAt = async (client: PGlite, inputId: string) =>
    (
      await client.query<{ claimed: boolean }>(
        "SELECT claimed_at IS NOT NULL AS claimed FROM conversation_judgments WHERE input_id = $1",
        [inputId],
      )
    ).rows;

  test("while M1 judges a thread's replies, the thread's turn waits in the queue; it is handed out once that judgment is over", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const judgments = createPostgresM1JudgmentStore(db);
    const turn = await fixture.turn();
    const reply = await heldReply(db, turn);
    expect(await judgments.claimReplies({ now })).toHaveLength(1);
    expect(await claimedAt(client, reply)).toEqual([{ claimed: true }]);
    await queue.enqueue(turn, entry());

    for (const ms of [0, 20_000, 40_000]) {
      expect([ms, await leaseAt(queue, ms)]).toEqual([ms, null]);
    }
    expect(await queue.outcome(turn.turn_id, at(50_000))).toBe("pending");
    // Its judge's deadline over, the claim holds the place no more.
    expect((await leaseAt(queue, JUDGMENT_BATCH_DEADLINE_MS))?.turn_id).toBe(
      turn.turn_id,
    );
  }, 60_000);

  test("while a thread's turn is out, M1 does not claim the thread's replies, and claims another thread's behind them; it claims them once the turn has ended", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const judgments = createPostgresM1JudgmentStore(db);
    const turn = await fixture.turn();
    await queue.enqueue(turn, entry());
    const taken = await leaseAt(queue, 0);
    if (taken === null) throw new Error("not taken");
    const reply = await heldReply(db, turn);
    // The older of the two, whatever the clock's grain.
    await db.execute(sql`
      UPDATE conversation_judgments
      SET created_at = created_at - interval '1 second'
      WHERE input_id = ${reply}::uuid`);
    const elsewhere = await heldReply(db, await fixture.turn());

    expect(await judgments.claimReplies({ now: at(1_000) })).toHaveLength(1);
    expect(await claimedAt(client, elsewhere)).toEqual([{ claimed: true }]);
    expect(await claimedAt(client, reply)).toEqual([{ claimed: false }]);
    expect(
      await queue.report({
        turnId: turn.turn_id,
        leaseId: taken.lease_id,
        runtimeId,
        result: { outcome: "completed", text: "answer" },
        now: at(2_000),
      }),
    ).toBe("recorded");

    expect(await judgments.claimReplies({ now: at(3_000) })).toHaveLength(1);
    expect(await claimedAt(client, reply)).toEqual([{ claimed: true }]);
  }, 60_000);

  test("with its runtime busy till past it, an overheard post's turn three minutes after the post ends unrun: nothing handed out, its judgment answered no_decision, one more on its channel's stale count, nothing for Slack", async () => {
    const { db } = await database();
    expect(await staleOverheardTurnScene(db, key())).toEqual({
      issued: "issued",
      out: 2,
      atLeaseBy: "pending",
      offered: null,
      past: { outcome: "failed", reason: "stale" },
      ended: "recorded",
      written: [true, false],
      answer: "no_decision",
      staleCount: [1],
      outbox: 0,
    });
  }, 60_000);

  test("with ten batches judging and ten threads' replies claimed, more than the eight cells that once held turns back, a turn no person called and a called one are each handed out at a runtime's ask", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const turn = await fixture.turn();
    // The batches' release is not what is under test.
    await client.exec("SET session_replication_role = replica");
    for (let n = 0; n < 10; n++) {
      await db.execute(sql`
        INSERT INTO judgment_batches (
          id, workspace_id, agent_id, conversation_id, slack_team_id,
          slack_channel_id, release_id, state, closed_at
        ) VALUES (
          ${crypto.randomUUID()}::uuid, ${turn.scope.workspace_id}::uuid,
          ${turn.scope.agent_id}::uuid, ${turn.scope.conversation_id}::uuid,
          'T0QUEUE', ${`C${n}JUDGING`}, 'rel-judging', 'judging',
          ${now.toISOString()}::timestamptz
        )`);
    }
    await client.exec("SET session_replication_role = origin");
    for (let n = 0; n < 10; n++) await heldReply(db, await fixture.turn());
    const judgments = createPostgresM1JudgmentStore(db);
    let claimed = 0;
    for (let n = 0; n < 10; n++) {
      claimed += (await judgments.claimReplies({ now })).length;
    }
    const called = await fixture.turn();
    await queue.enqueue(turn, {
      ...entry(),
      priorityClass: "engaged",
      requester: { kind: "agent", id: turn.scope.agent_id },
    });
    await queue.enqueue(called, entry());

    expect(claimed).toBe(10);
    expect((await leaseAt(queue, 1_000))?.turn_id).toBe(called.turn_id);
    expect((await leaseAt(queue, 2_000))?.turn_id).toBe(turn.turn_id);
  }, 60_000);
});

describe("calls of unknown end hold back no turn of another topic", () => {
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
  const lease = {
    runtimeId,
    now,
    leaseMs: CONVERSATION_TURN_LEASE_MS,
  };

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
  test("a turn's calls of unknown end, past its end, hold back no turn of another topic", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const first = await fixture.turn();
    await queue.enqueue(first, entry());
    const taken = await queue.lease(lease);
    if (taken === null) throw new Error("not taken");
    await unknownCall(db, first, "of_turn");
    await unknownCall(db, first, "of_turn");
    await queue.report({
      turnId: first.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "answer" },
      now,
    });
    const other = await fixture.turn();
    await queue.enqueue(other, entry());
    expect((await queue.lease(lease))?.turn_id).toBe(other.turn_id);
  }, 60_000);

  test("with calls of unknown end, one to an agent, on eight agents, a called turn of a ninth is handed out, and the reconciler's count by agent warns of none", async () => {
    const { db } = await database();
    const queue = createPostgresConversationTurnQueue(db, key());
    for (let n = 0; n < 8; n++) {
      const fixture = await conversationTurnQueueFixture(db);
      await unknownCall(db, await fixture.turn(), "no_turn");
    }
    const fixture = await conversationTurnQueueFixture(db);
    await queue.enqueue(await fixture.turn(), entry());
    expect(await queue.lease(lease)).not.toBeNull();
    expect(
      await createPostgresCallLedger(db).unknownByAgent({
        atLeast: CONVERSATION_CALL_UNKNOWN_WARN_AT,
        limit: 1_000,
      }),
    ).toEqual([]);
  }, 60_000);
});

/** The id of the reply's judgment, by the input it was held with. */
const judgmentOf = async (
  client: PGlite,
  input: string,
): Promise<string | undefined> =>
  (
    await client.query<{ id: string }>(
      "SELECT id FROM conversation_judgments WHERE input_id = $1",
      [input],
    )
  ).rows[0]?.id;

describe("M1 waiting out a 429 holds no thread", () => {
  test("while M1 waits out a 429 on a thread's reply, another topic's called turn is handed out, then the thread's own; after the wait it makes no call and the reply is recorded not called (concurrency_limited), not failed", async () => {
    // The thread's turn is read on the database's clock after the wait.
    const now = new Date();
    const at = (ms: number) => new Date(now.getTime() + ms);
    const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const lease = (ms: number) =>
      queue.lease({
        runtimeId,
        now: at(ms),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
    const entry = (ms: number) => ({
      inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
      attempt: 1,
      priorityClass: "called" as const,
      requester: { kind: "user" as const, id: "U0MENTION" },
      takeBy: at(ms + 30_000),
      now: at(ms),
    });
    const thread = await fixture.turn();
    const reply = await heldReply(db, thread);
    const elsewhere = await fixture.turn();

    let elapsed = 0;
    const calls: number[] = [];
    const during: Record<string, unknown> = {};
    const judge = createM1Judge({
      gate: async () => true,
      bots: async () => {
        throw new Error("no post names anyone");
      },
      release: async () => ({
        outcome: "ready",
        releaseId: "release-429",
        connectionId: "connection-429",
        model: "model-429",
        instructions: "",
      }),
      context: {
        assemble: async (_ref, input) => ({
          ...fitContext({ ...input, fragments: [] }),
          unreadable: 0,
          summaryVersion: 0,
        }),
      },
      executor: {
        run: (async (input: { attempt: number }) => {
          calls.push(input.attempt);
          return calls.length === 1
            ? {
                outcome: "provider_error",
                callId: crypto.randomUUID(),
                status: 429,
                retryable: true,
              }
            : {
                outcome: "answered",
                callId: crypto.randomUUID(),
                value: { decision: "quiet", reason: "unclear" },
              };
        }) as never,
      },
      clock: () => now.getTime() + elapsed,
      sleep: async (ms) => {
        await queue.enqueue(elsewhere, entry(1_000));
        const other = await lease(1_000);
        during.elsewhere = other?.turn_id === elsewhere.turn_id;
        if (other === null) throw new Error("no turn handed out");
        await queue.report({
          turnId: other.turn_id,
          leaseId: other.lease_id,
          runtimeId,
          result: { outcome: "completed", text: "answer" },
          now: at(2_000),
        });
        await queue.enqueue(thread, entry(3_000));
        during.thread = (await lease(3_000))?.turn_id === thread.turn_id;
        elapsed += ms;
      },
    });

    const store = createPostgresM1JudgmentStore(db);
    // Read before the judgment: a held reply's input goes once it is judged.
    const judgment = await judgmentOf(client, reply);
    const run = await runReplyJudgments({
      store: {
        ...store,
        // The fixture's agent has no release row for the record to name.
        finishReply: (id, record, options) =>
          store.finishReply(
            id,
            record === null ? null : { ...record, releaseId: null as never },
            options,
          ),
      },
      judge,
      logger: { warn: () => {}, info: () => {} },
      deadline: Number.POSITIVE_INFINITY,
    });

    expect(during).toEqual({ elsewhere: true, thread: true });
    expect(calls).toEqual([1]);
    expect(run.judged).toBe(1);
    expect(
      (
        await client.query(
          "SELECT outcome, reason, attempts FROM conversation_judgments WHERE id = $1",
          [judgment],
        )
      ).rows,
    ).toEqual([
      { outcome: "not_called", reason: "concurrency_limited", attempts: 0 },
    ]);
  }, 60_000);
});

describe("M1 back from a 429 wait asks for its thread again", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());

  /** A database, its queue and store, on a clock counted from `now`. */
  async function scene(now: Date) {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const store = createPostgresM1JudgmentStore(db);
    const at = (ms: number) => new Date(now.getTime() + ms);
    type Out = NonNullable<Awaited<ReturnType<typeof queue.lease>>>;
    const enqueue = (turn: QueuedConversationTurn, ms: number) =>
      queue.enqueue(turn, {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called" as const,
        requester: { kind: "user" as const, id: "U0MENTION" },
        takeBy: at(ms + 30_000),
        now: at(ms),
      });
    const lease = (ms: number) =>
      queue.lease({
        runtimeId,
        now: at(ms),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
    return {
      client,
      db,
      fixture,
      store,
      at,
      enqueue,
      lease,
      end: (turn: Out, ms: number) =>
        queue.report({
          turnId: turn.turn_id,
          leaseId: turn.lease_id,
          runtimeId,
          result: { outcome: "completed", text: "answer" },
          now: at(ms),
        }),
      /** A thread with a reply held for its judgment. */
      async repliedThread() {
        const thread = await fixture.turn();
        return { thread, input: await heldReply(db, thread) };
      },
      /** `count` turns of other topics, handed out at `ms`. */
      async turnsOut(count: number, ms: number) {
        const out: Out[] = [];
        for (let n = 0; n < count; n++) {
          const turn = await fixture.turn();
          await enqueue(turn, ms);
          const leased = await lease(ms);
          if (leased === null) throw new Error("no turn handed out");
          out.push(leased);
        }
        return out;
      },
    };
  }

  const fixed = new Date("2026-11-24T00:00:00.000Z");

  test("a reply that waits for its judgment is told on the queue's channel once its transaction has committed", async () => {
    const s = await scene(fixed);
    const thread = await s.fixture.turn();
    const told: string[] = [];
    await s.client.listen(CONVERSATION_TURN_QUEUE_CHANNEL, (payload) => {
      told.push(payload);
    });
    await heldReply(s.db, thread);
    expect(told).toEqual(["reply_waiting"]);
    expect(await s.store.claimReplies({ now: fixed })).toHaveLength(1);
  }, 60_000);

  test("a thread's second claimed reply goes back unclaimed when the first lost its wait to the thread's turn, and is claimed again once that turn has ended", async () => {
    const s = await scene(fixed);
    const { thread } = await s.repliedThread();
    await heldReply(s.db, thread);
    const claimed = await s.store.claimReplies({ now: fixed });
    const [first, second] = claimed;
    if (first === undefined || second === undefined) throw new Error("two");
    await s.store.waiting({ reply: first.id }, s.at(11_000));
    await s.enqueue(thread, 1_000);
    const turn = await s.lease(1_000);
    expect(turn?.turn_id).toBe(thread.turn_id);

    expect(
      await s.store.waited({ reply: first.id }, { now: s.at(11_000) }),
    ).toBe(false);
    expect(
      (
        await s.client.query(
          "SELECT claimed_at IS NOT NULL AS claimed FROM conversation_judgments WHERE id = ANY($1) ORDER BY created_at, id",
          [[first.id, second.id]],
        )
      ).rows,
    ).toEqual([{ claimed: true }, { claimed: false }]);

    await s.store.finishReply(first.id, null);
    const again = (ms: number) => s.store.claimReplies({ now: s.at(ms) });
    expect(await again(12_000)).toEqual([]);
    if (turn === null) throw new Error("turn");
    await s.end(turn, 13_000);
    expect((await again(13_000)).map((each) => each.id)).toEqual([second.id]);
  }, 60_000);

  test("with ten turns of other topics out, more than the eight cells that once held judgments back, M1 claims a thread's reply at once", async () => {
    const s = await scene(fixed);
    const { input } = await s.repliedThread();
    const out = await s.turnsOut(10, 1_000);

    const claimed = await s.store.claimReplies({ now: s.at(2_000) });

    expect(out).toHaveLength(10);
    expect(claimed).toHaveLength(1);
    expect(
      (
        await s.client.query(
          "SELECT claimed_at IS NOT NULL AS claimed FROM conversation_judgments WHERE input_id = $1",
          [input],
        )
      ).rows,
    ).toEqual([{ claimed: true }]);
  }, 60_000);

  /** M1's judge over the scene: `limited` 429s, then `answer`, on a clock of its own. */
  function judging(
    s: Awaited<ReturnType<typeof scene>>,
    now: Date,
    answer: { decision: "quiet" | "speak"; reason: string },
    whileAsleep: (ms: number, nth: number) => Promise<void>,
    gate: Parameters<typeof createM1Judge>[0]["gate"] = async () => true,
    limited = 1,
  ) {
    let elapsed = 0;
    const calls: number[] = [];
    const sleeps: number[] = [];
    // The judgments whose speak was handed on, to make their unasked turn.
    const said: string[] = [];
    let assembled = 0;
    const judge = createM1Judge({
      gate,
      bots: async () => {
        throw new Error("no post names anyone");
      },
      release: async () => ({
        outcome: "ready",
        releaseId: "release-429",
        connectionId: "connection-429",
        model: "model-429",
        instructions: "",
      }),
      context: {
        assemble: async (_ref, input) => {
          assembled += 1;
          return {
            ...fitContext({ ...input, fragments: [] }),
            unreadable: 0,
            summaryVersion: 0,
          };
        },
      },
      executor: {
        run: (async (input: { attempt: number }) => {
          calls.push(input.attempt);
          return calls.length <= limited
            ? {
                outcome: "provider_error",
                callId: crypto.randomUUID(),
                status: 429,
                retryable: true,
              }
            : {
                outcome: "answered",
                callId: crypto.randomUUID(),
                value: { ...answer, reply_to: null },
              };
        }) as never,
      },
      clock: () => now.getTime() + elapsed,
      sleep: async (ms) => {
        sleeps.push(ms);
        await whileAsleep(ms, sleeps.length);
        elapsed += ms;
      },
    });
    const run = (deadline = Number.POSITIVE_INFINITY) =>
      runReplyJudgments({
        store: {
          ...s.store,
          // The fixture's agent has no release row for the record to name.
          finishReply: (id, record, options) =>
            s.store.finishReply(
              id,
              record === null ? null : { ...record, releaseId: null as never },
              options,
            ),
        },
        judge,
        speaker: {
          speak: async (spoken) => {
            said.push(spoken.judgmentId);
          },
        },
        logger: { warn: () => {}, info: () => {} },
        deadline,
      });
    const recorded = async (input: string) =>
      (
        await s.client.query(
          "SELECT outcome, decision, reason, attempts FROM conversation_judgments WHERE call_key = $1",
          [`${input}:m1`],
        )
      ).rows;
    return {
      run,
      recorded,
      calls,
      sleeps,
      said,
      assembled: () => assembled,
    };
  }

  /** The record of the judgment `id`, read before its reply's input went. */
  const recordedAs = async (
    s: Awaited<ReturnType<typeof scene>>,
    id: string | undefined,
  ) =>
    (
      await s.client.query(
        "SELECT outcome, decision, reason, attempts FROM conversation_judgments WHERE id = $1",
        [id],
      )
    ).rows;
  // What a judgment whose thread went to a turn while it waited records: not
  // called, with no call of its own counted.
  const LEFT_TO_ITS_TURN = {
    outcome: "not_called",
    decision: "quiet",
    reason: "concurrency_limited",
    attempts: 0,
  };

  /** The reply's judgment row made at `now`, so its two minutes end by the judge's clock. */
  const heldSince = (
    s: Awaited<ReturnType<typeof scene>>,
    input: string,
    now: Date,
  ) =>
    s.client.query(
      "UPDATE conversation_judgments SET created_at = $1 WHERE input_id = $2",
      [now.toISOString(), input],
    );
  const rowsOfReply = async (
    s: Awaited<ReturnType<typeof scene>>,
    input: string,
  ) =>
    (
      await s.client.query<{ judgments: number; held: number }>(
        `SELECT
           (SELECT count(*)::int FROM conversation_judgments
             WHERE input_id = $1 OR call_key = $2) AS judgments,
           (SELECT count(*)::int FROM conversation_inputs WHERE id = $1) AS held`,
        [input, `${input}:m1`],
      )
    ).rows[0];

  /** Whether the reply's judgment is claimed, and till when it waits unclaimed. */
  const lineOf = async (s: Awaited<ReturnType<typeof scene>>, input: string) =>
    (
      await s.client.query<{ claimed: boolean; waiting_until: Date | null }>(
        "SELECT claimed_at IS NOT NULL AS claimed, waiting_until FROM conversation_judgments WHERE input_id = $1",
        [input],
      )
    ).rows[0];
  const QUIET = { decision: "quiet", reason: "unclear" } as const;

  test("through its judge: with ten turns of other topics out, more than the eight cells that once held judgments back, a reply's judgment back from its 429 wait calls again at once and judges", async () => {
    const now = new Date();
    const s = await scene(now);
    const { input } = await s.repliedThread();
    await heldSince(s, input, now);
    let out = 0;
    const judged = judging(s, now, QUIET, async (_ms, nth) => {
      if (nth === 1) out = (await s.turnsOut(10, 1_000)).length;
    });
    const run = await judged.run();

    expect(out).toBe(10);
    expect(judged.sleeps).toEqual([10_000]);
    expect(judged.calls).toEqual([1, 2]);
    expect(run).toEqual({ judged: 1, dropped: 0, voided: 0 });
    expect(await judged.recorded(input)).toEqual([
      { outcome: "judged", decision: "quiet", reason: "unclear", attempts: 2 },
    ]);
  }, 60_000);

  test("through its judge: a person's reply whose provider answers 429 past its claim's two minutes is kept and not dropped, another thread's reply is judged meanwhile, and once the provider's wait is over it is judged once, numbered on past the ledger's calls, its record counting that one call", async () => {
    const now = new Date();
    const s = await scene(now);
    const { thread, input } = await s.repliedThread();
    await heldSince(s, input, now);
    const limitedOut = judging(
      s,
      now,
      QUIET,
      async () => {},
      undefined,
      Number.POSITIVE_INFINITY,
    );
    // A pass taking it again at once would call again at once, past this.
    expect(await limitedOut.run(Date.now() + 15_000)).toEqual({
      judged: 0,
      dropped: 0,
      voided: 0,
    });
    const made = limitedOut.calls.length;
    // At 0, 10, 30 and 70 s as the wait doubles; the next is past two minutes.
    expect(made).toBe(4);
    expect(limitedOut.calls).toEqual(
      Array.from({ length: made }, (_, n) => n + 1),
    );
    expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });
    expect((await lineOf(s, input))?.claimed).toBe(false);
    // The calls the executor recorded, the last of them as the ledger has it.
    const { scope } = thread;
    await s.db.execute(sql`
      INSERT INTO conversation_calls (id, workspace_id, agent_id, token_hash,
        root_kind, connection_id, path, model, max_tokens, max_request_bytes,
        state, exchange_id, expires_at, started_at, ended_at,
        conversation_id, call_class, call_key, attempt)
      VALUES (${crypto.randomUUID()}::uuid, ${scope.workspace_id}::uuid,
        ${scope.agent_id}::uuid, decode(md5(random()::text), 'hex'), 'none',
        'conn', '/v1/messages', 'claude-haiku-5', 1, 1, 'resolved',
        ${crypto.randomUUID()}, now(), now(), now(),
        ${scope.conversation_id}::uuid, 'm1', ${`${input}:m1`}, ${made})`);

    const other = await s.repliedThread();
    const meanwhile = judging(s, now, QUIET, async () => {}, undefined, 0);
    expect(await meanwhile.run()).toEqual({ judged: 1, dropped: 0, voided: 0 });
    expect(await meanwhile.recorded(other.input)).toEqual([
      { outcome: "judged", decision: "quiet", reason: "unclear", attempts: 1 },
    ]);
    expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });

    await s.client.query(
      "UPDATE conversation_judgments SET waiting_until = now() - interval '1 second' WHERE input_id = $1",
      [input],
    );
    const after = judging(s, now, QUIET, async () => {}, undefined, 0);
    expect(await after.run()).toEqual({ judged: 1, dropped: 0, voided: 0 });
    expect(after.calls).toEqual([made + 1]);
    expect(await after.recorded(input)).toEqual([
      { outcome: "judged", decision: "quiet", reason: "unclear", attempts: 1 },
    ]);
  }, 60_000);

  describe("a person's reply whose judge's claim lapses (two minutes after it) is not given up", () => {
    const LAPSE_MS = 120_000;
    const claimAt = async (s: Awaited<ReturnType<typeof scene>>, ms: number) =>
      s.store.claimReplies({ now: s.at(ms) });

    test("another look at the very moment the judge's own wait ends leaves the reply and takes it again; the judge's late write changes nothing", async () => {
      const s = await scene(fixed);
      const { input } = await s.repliedThread();
      const [first] = await claimAt(s, 0);
      if (first === undefined || first.claim === undefined)
        throw new Error("1");
      // The judge's wait ends where the lapse begins: no 429 wait.
      expect(first.freshTill.getTime()).toBe(fixed.getTime() + LAPSE_MS);

      const [again] = await claimAt(s, LAPSE_MS);
      expect(again?.id).toBe(first.id);
      expect(again?.claim).not.toBe(first.claim);
      expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });

      // The first judge writes at last: its claim is no longer the row's.
      const late = await s.store.finishReply(first.id, null, {
        claim: first.claim,
        waitedOut: first.subject,
      });
      expect(late).toBe("released");
      expect((await lineOf(s, input))?.claimed).toBe(true);
      expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });
    }, 60_000);

    test("a judge that died leaves its reply, claimed again by the next look after any time", async () => {
      const s = await scene(fixed);
      const { input } = await s.repliedThread();
      const [dead] = await claimAt(s, 0);
      if (dead === undefined) throw new Error("claimed");
      for (const hours of [1, 30]) {
        const [next] = await claimAt(s, hours * 3_600_000);
        expect(next?.id).toBe(dead.id);
        expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });
      }
      expect((await lineOf(s, input))?.waiting_until).toBeNull();
    }, 60_000);

    test("after a dead judge's claim lapses, 다음 판단자가 그 답글을 한 번 판단한다, and 늦은 finishReply가 새 claim을 덮지 않는다", async () => {
      const s = await scene(fixed);
      const { input } = await s.repliedThread();
      const [dead] = await claimAt(s, 0);
      if (dead === undefined || dead.claim === undefined) throw new Error("1");
      const [next] = await claimAt(s, LAPSE_MS + 1_000);
      if (next === undefined || next.claim === undefined) throw new Error("2");
      const record = (releaseId: string | null) => ({
        verdict: {
          outcome: "judged" as const,
          decision: "quiet" as const,
          reason: "unclear" as const,
        },
        refs: next.subject.posts.map((post) => post.ts),
        sources: { keys: [], overflow: false },
        releaseId: releaseId as never,
        callKey: `${input}:m1` as never,
        attempts: 1,
        summary: null,
        target: null,
      });

      // The dead judge wakes first: nothing is written under the new claim.
      expect(
        await s.store.finishReply(dead.id, record(null), { claim: dead.claim }),
      ).toBe("released");
      expect(await recordedAs(s, dead.id)).toEqual([
        { outcome: null, decision: null, reason: null, attempts: 0 },
      ]);
      expect((await lineOf(s, input))?.claimed).toBe(true);

      // The next judge writes once; the dead one's write after it is no second.
      expect(
        await s.store.finishReply(next.id, record(null), { claim: next.claim }),
      ).toBe("written");
      expect(
        await s.store.finishReply(dead.id, record(null), { claim: dead.claim }),
      ).toBe("dropped");
      expect(
        (
          await s.client.query(
            "SELECT count(*)::int AS n FROM conversation_judgments WHERE outcome IS NOT NULL AND call_key = $1",
            [`${input}:m1`],
          )
        ).rows,
      ).toEqual([{ n: 1 }]);
    }, 60_000);
  });

  describe("a late judge's write whose claim another replica takes between its read and its write", () => {
    const LAPSE_MS = 120_000;
    /** The store of a judge on `s`, before whose write `between` commits. */
    const judgeAcross = (
      s: Awaited<ReturnType<typeof scene>>,
      between: () => Promise<unknown>,
    ) => {
      let crossed = false;
      const db = new Proxy(s.db, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target);
          if (prop === "transaction" && !crossed) {
            return async (...args: Parameters<Database["transaction"]>) => {
              crossed = true;
              await between();
              return target.transaction(...args);
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return createPostgresM1JudgmentStore(db);
    };
    const claimOf = async (s: Awaited<ReturnType<typeof scene>>, id: string) =>
      (
        await s.client.query<{ claim: string | null; outcome: string | null }>(
          "SELECT claimed_at::text AS claim, outcome FROM conversation_judgments WHERE id = $1",
          [id],
        )
      ).rows[0];

    test("leaves the new claim and writes nothing, given back or judged, and the new claim's judge writes once", async () => {
      const s = await scene(fixed);
      const { input } = await s.repliedThread();
      const claimAt = (ms: number) => s.store.claimReplies({ now: s.at(ms) });
      const [a] = await claimAt(0);
      if (a === undefined || a.claim === undefined) throw new Error("a");

      // A gives its reply back late; B's claim commits before A's write.
      let b: Awaited<ReturnType<typeof claimAt>>[number] | undefined;
      const giveBack = await judgeAcross(s, async () => {
        [b] = await claimAt(LAPSE_MS);
      }).finishReply(a.id, null, {
        claim: a.claim,
        waitedOut: { ...a.subject, askAgainAt: s.at(LAPSE_MS + 10_000) },
      });
      if (b === undefined || b.claim === undefined) throw new Error("b");
      expect(b.id).toBe(a.id);
      expect(giveBack).toBe("released");
      expect(await claimOf(s, a.id)).toEqual({ claim: b.claim, outcome: null });
      expect((await lineOf(s, input))?.waiting_until).toBeNull();

      // B writes its judgment late; C's claim commits before B's write.
      const record = {
        verdict: {
          outcome: "judged" as const,
          decision: "quiet" as const,
          reason: "unclear" as const,
        },
        refs: b.subject.posts.map((post) => post.ts),
        sources: { keys: [], overflow: false },
        releaseId: null as never,
        callKey: `${input}:m1` as never,
        attempts: 1,
        summary: null,
        target: null,
      };
      let c: Awaited<ReturnType<typeof claimAt>>[number] | undefined;
      const lateWrite = await judgeAcross(s, async () => {
        [c] = await claimAt(2 * LAPSE_MS);
      }).finishReply(b.id, record, { claim: b.claim });
      if (c === undefined || c.claim === undefined) throw new Error("c");
      expect(lateWrite).toBe("released");
      expect(await claimOf(s, a.id)).toEqual({ claim: c.claim, outcome: null });
      expect(await recordedAs(s, a.id)).toEqual([
        { outcome: null, decision: null, reason: null, attempts: 0 },
      ]);
      expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });

      expect(await s.store.finishReply(c.id, record, { claim: c.claim })).toBe(
        "written",
      );
      expect(
        (
          await s.client.query(
            "SELECT count(*)::int AS n FROM conversation_judgments WHERE outcome IS NOT NULL AND call_key = $1",
            [`${input}:m1`],
          )
        ).rows,
      ).toEqual([{ n: 1 }]);
    }, 60_000);

    test("a late failed call's drop of the held text before its row is undone with it, and the new claim keeps the reply", async () => {
      const s = await scene(fixed);
      const { input } = await s.repliedThread();
      const claimAt = (ms: number) => s.store.claimReplies({ now: s.at(ms) });
      const [a] = await claimAt(0);
      if (a === undefined || a.claim === undefined) throw new Error("a");

      // A's provider failed: it drops the held text, then misses its row.
      let b: Awaited<ReturnType<typeof claimAt>>[number] | undefined;
      const failed = await judgeAcross(s, async () => {
        [b] = await claimAt(LAPSE_MS);
      }).finishReply(a.id, null, { claim: a.claim });
      if (b === undefined || b.claim === undefined) throw new Error("b");
      expect(failed).toBe("released");
      expect(await claimOf(s, a.id)).toEqual({ claim: b.claim, outcome: null });
      expect(await rowsOfReply(s, input)).toEqual({ judgments: 1, held: 1 });
      expect(
        (
          await s.client.query(
            "SELECT input_id FROM conversation_judgments WHERE id = $1",
            [a.id],
          )
        ).rows,
      ).toEqual([{ input_id: input }]);
    }, 60_000);

    test("a late judgment its reply's edit or delete voids writes no voided row and changes nothing, and the new claim keeps the reply", async () => {
      for (const change of ["edited", "deleted"] as const) {
        const s = await scene(fixed);
        const { thread, input } = await s.repliedThread();
        const claimAt = (ms: number) => s.store.claimReplies({ now: s.at(ms) });
        const [a] = await claimAt(0);
        if (a === undefined || a.claim === undefined) throw new Error("a");
        const refs = a.subject.posts.map((post) => post.ts);
        const [ts] = refs;
        if (ts === undefined) throw new Error("ts");

        // The reply changes while A's model reads it.
        const marks = createPostgresSlackSourceMarkStore(s.db);
        const mark = {
          workspaceId: thread.scope.workspace_id,
          teamId: "T0QUEUE",
          channelId: "C0QUEUE",
          ts,
          at: new Date(),
        };
        if (change === "edited") await marks.markEdited(mark, "after");
        else await marks.markDeleted(mark);
        const before = await s.client.query<Record<string, unknown>>(
          "SELECT * FROM conversation_judgments ORDER BY id",
        );
        const inputsBefore = await s.client.query(
          "SELECT id, body, buffer_expires_at FROM conversation_inputs ORDER BY id",
        );

        // Another replica's claim commits before A's write. No look claims a
        // deleted reply, so there the claim is written as one would be.
        let taken: string | undefined;
        const late = await judgeAcross(s, async () => {
          if (change === "edited") {
            const [b] = await claimAt(LAPSE_MS);
            taken = b?.claim;
            return;
          }
          const claimed = await s.client.query<{ claim: string }>(
            "UPDATE conversation_judgments SET claimed_at = $1 WHERE id = $2 RETURNING claimed_at::text AS claim",
            [s.at(LAPSE_MS).toISOString(), a.id],
          );
          taken = claimed.rows[0]?.claim;
        }).finishReply(
          a.id,
          {
            verdict: {
              outcome: "judged" as const,
              decision: "quiet" as const,
              reason: "unclear" as const,
            },
            refs,
            sources: { keys: [], overflow: false },
            releaseId: null as never,
            callKey: `${input}:m1` as never,
            attempts: 1,
            summary: null,
            target: null,
          },
          { claim: a.claim, read: { body: "a reply", editMark: null } },
        );
        if (taken === undefined) throw new Error(change);
        expect([change, late]).toEqual([change, "released"]);
        // Only the other claim changed the rows; A wrote no voided row.
        const after = await s.client.query<Record<string, unknown>>(
          "SELECT * FROM conversation_judgments ORDER BY id",
        );
        expect(after.rows).toEqual(
          before.rows.map((row) =>
            row.id === a.id
              ? {
                  ...row,
                  claimed_at: after.rows.find((r) => r.id === a.id)?.claimed_at,
                }
              : row,
          ),
        );
        expect(await claimOf(s, a.id)).toEqual({ claim: taken, outcome: null });
        expect(
          (
            await s.client.query(
              "SELECT id, body, buffer_expires_at FROM conversation_inputs ORDER BY id",
            )
          ).rows,
        ).toEqual(inputsBefore.rows);
      }
    }, 60_000);
  });

  test("a thread's waited-out first reply, a person's in a thread the agent took part in, goes back in line ahead of the second, both unclaimed, and once its provider's wait is over a later look claims both in their order", async () => {
    const s = await scene(fixed);
    const { thread } = await s.repliedThread();
    await heldReply(s.db, thread);
    // The earlier reply has the greater id, so an order by id cannot pass.
    await s.client.query(
      `WITH o AS (
         SELECT id, row_number() OVER (ORDER BY id DESC) AS n
         FROM conversation_judgments)
       UPDATE conversation_judgments j
       SET created_at = $1::timestamptz + o.n * interval '1 second'
       FROM o WHERE o.id = j.id`,
      [fixed.toISOString()],
    );
    const [first, second] = await s.store.claimReplies({ now: fixed });
    if (first === undefined || second === undefined) throw new Error("two");
    expect(first.id > second.id).toBe(true);

    expect(
      await s.store.finishReply(first.id, null, {
        waitedOut: { ...first.subject, askAgainAt: s.at(10_000) },
      }),
    ).toBe("released");
    expect(
      (
        await s.client.query(
          "SELECT id, claimed_at IS NOT NULL AS claimed FROM conversation_judgments ORDER BY created_at, id",
        )
      ).rows,
    ).toEqual([
      { id: first.id, claimed: false },
      { id: second.id, claimed: false },
    ]);
    const look = async (ms: number) =>
      (await s.store.claimReplies({ now: s.at(ms) })).map((each) => each.id);
    expect(await look(9_000)).toEqual([]);
    expect(await look(10_000)).toEqual([first.id, second.id]);
  }, 60_000);

  test("a reply of work going on (m1_to_task) whose judgment waited it out keeps its record for its work, failed as timed out like one given up unclaimed, not as a provider's error", async () => {
    const s = await scene(fixed);
    const { input } = await s.repliedThread();
    await s.client.query(
      "UPDATE conversation_judgments SET grade = 'm1_to_task' WHERE input_id = $1",
      [input],
    );
    const [claimed] = await s.store.claimReplies({ now: fixed });
    if (claimed === undefined) throw new Error("no reply claimed");

    expect(
      await s.store.finishReply(claimed.id, null, {
        waitedOut: claimed.subject,
      }),
    ).toBe("dropped");
    expect(
      (
        await s.client.query(
          "SELECT outcome, reason FROM conversation_judgments WHERE id = $1",
          [claimed.id],
        )
      ).rows,
    ).toEqual([{ outcome: "failed", reason: "timed_out" }]);
  }, 60_000);

  test("while a reply's judgment waits, the turns of its thread go out one at a time: of two queued, the second is not handed out till the first has ended; back from its wait the judgment makes no call and no turn of its own", async () => {
    // The thread's turns are read on the database's clock after the wait.
    const now = new Date();
    const s = await scene(now);
    const { thread, input } = await s.repliedThread();
    const second = await s.fixture.turn(thread);
    const out: (string | null)[] = [];
    const judged = judging(
      s,
      now,
      { decision: "speak", reason: "needs_agent" },
      async (_ms, nth) => {
        if (nth !== 1) return;
        await s.enqueue(thread, 1_000);
        await s.enqueue(second, 1_000);
        const first = await s.lease(1_000);
        // The thread's one call place is what holds the second.
        const beside = await s.lease(2_000);
        out.push(first?.turn_id ?? null, beside?.turn_id ?? null);
        if (first !== null) await s.end(first, 5_000);
        const next = await s.lease(6_000);
        out.push(next?.turn_id ?? null);
        if (next !== null) await s.end(next, 9_000);
      },
    );
    const judgment = await judgmentOf(s.client, input);
    await judged.run();

    expect(out).toEqual([thread.turn_id, null, second.turn_id]);
    expect(judged.calls).toEqual([1]);
    expect(judged.said).toEqual([]);
    // The thread's turns are the two people called, and none of the judgment's.
    expect(
      (
        await s.client.query(
          "SELECT count(*)::int AS turns FROM conversation_turn_queue WHERE topic_id = $1",
          [thread.scope.topic_id],
        )
      ).rows,
    ).toEqual([{ turns: 2 }]);
    expect(await recordedAs(s, judgment)).toEqual([LEFT_TO_ITS_TURN]);
  }, 60_000);

  test("a turn of the reply's thread handed out and ended while its judgment waited: back from the wait the judgment makes no call on the context it read before, speaks nothing, and the reply is recorded not called (concurrency_limited), never failed(provider_error)", async () => {
    // The thread's turn is read on the database's clock after the wait.
    const now = new Date();
    const s = await scene(now);
    const { thread, input } = await s.repliedThread();
    let handedOut = false;
    const judged = judging(
      s,
      now,
      // What a second call on the old context could answer.
      { decision: "speak", reason: "needs_agent" },
      async (_ms, nth) => {
        if (nth !== 1) return;
        // The agent answers in the thread, and that turn ends, in the wait.
        await s.enqueue(thread, 1_000);
        const turn = await s.lease(1_000);
        handedOut = turn?.turn_id === thread.turn_id;
        if (turn !== null) await s.end(turn, 2_000);
      },
    );
    const judgment = await judgmentOf(s.client, input);
    const run = await judged.run();

    expect(handedOut).toBe(true);
    expect(judged.assembled()).toBe(1);
    expect(judged.calls).toEqual([1]);
    expect(judged.said).toEqual([]);
    expect(judged.sleeps).toEqual([10_000]);
    expect(run.judged).toBe(1);
    expect(await recordedAs(s, judgment)).toEqual([LEFT_TO_ITS_TURN]);
    // Its one call, the provider's 429, is on no record of a failure.
    expect(await judged.recorded(input)).toEqual([]);
  }, 60_000);

  test("the switch lowered while a reply of work going on waits out a 429: back from the wait its judgment makes no call, and the reply's record, kept for its work, is not called (model_unavailable), not failed(provider_error)", async () => {
    const now = new Date();
    const s = await scene(now);
    const { thread, input } = await s.repliedThread();
    await s.client.query(
      "UPDATE conversation_judgments SET grade = 'm1_to_task' WHERE input_id = $1",
      [input],
    );
    const judgment = await judgmentOf(s.client, input);
    const judged = judging(
      s,
      now,
      { decision: "speak", reason: "needs_agent" },
      async (_ms, nth) => {
        if (nth !== 1) return;
        await s.client.query(
          "UPDATE agents SET conversation_rollout = 'off' WHERE id = $1",
          [thread.scope.agent_id],
        );
      },
      // The store's own gate: the switch as the database has it.
      (subject) => s.store.gateOpen(subject),
    );
    const run = await judged.run();

    expect(judged.calls).toEqual([1]);
    expect(judged.said).toEqual([]);
    expect(run).toEqual({ judged: 0, dropped: 1, voided: 0 });
    expect(await recordedAs(s, judgment)).toEqual([
      {
        outcome: "not_called",
        decision: "quiet",
        reason: "model_unavailable",
        attempts: 0,
      },
    ]);
  }, 60_000);
});

describe("how long a reply waits for its judgment", () => {
  const now = new Date("2026-11-24T00:00:00.000Z");
  const pastBuffer = JUDGMENT_BUFFER_TTL_MS + 1_000;

  /**
   * A reply held `ageMs` before `now` with the buffer's time from then, of
   * `grade`, or with no reply judgment for an overheard one; `ended` once
   * judged. What a buffer purge and then a claim, both at `now`, left.
   */
  const purgedThenClaimed = async (
    grade: "m1" | "m1_engaged" | "m1_to_task" | "overheard",
    ageMs: number,
    ended = false,
  ) => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const reply = await heldReply(db, await fixture.turn());
    const heldAt = new Date(now.getTime() - ageMs);
    await client.query(
      "UPDATE conversation_inputs SET buffer_expires_at = $2 WHERE id = $1",
      [
        reply,
        new Date(heldAt.getTime() + JUDGMENT_BUFFER_TTL_MS).toISOString(),
      ],
    );
    if (grade === "overheard") {
      await client.query(
        "DELETE FROM conversation_judgments WHERE input_id = $1",
        [reply],
      );
    } else {
      await client.query(
        `UPDATE conversation_judgments SET grade = $1, created_at = $2,
           rule_decision = CASE WHEN $1 = 'm1_engaged' THEN 'none' ELSE rule_decision END,
           rule_reason = CASE WHEN $1 = 'm1_engaged' THEN 'stray_reply' ELSE rule_reason END
         WHERE input_id = $3`,
        [grade, heldAt.toISOString(), reply],
      );
    }
    if (ended) {
      await client.query(
        `UPDATE conversation_judgments SET outcome = 'judged',
           decision = 'quiet', reason = 'human_conversation', judged_at = $2
         WHERE input_id = $1`,
        [reply, heldAt.toISOString()],
      );
    }
    await purgeJudgmentBuffer(db, { limit: 100, dryRun: false, now });
    const claimed = await createPostgresM1JudgmentStore(db).claimReplies({
      now,
    });
    const held = await client.query(
      "SELECT 1 FROM conversation_inputs WHERE id = $1",
      [reply],
    );
    return { held: held.rows.length === 1, claimed: claimed.length };
  };

  test("a person's reply in a thread of work done (m1) waiting past the buffer's time stays through its purge and is judged", async () => {
    expect(await purgedThenClaimed("m1", pastBuffer)).toEqual({
      held: true,
      claimed: 1,
    });
  }, 60_000);

  test("a person's reply in a thread the agent took part in (m1_engaged) waiting past the buffer's time stays through its purge and is judged", async () => {
    expect(await purgedThenClaimed("m1_engaged", pastBuffer)).toEqual({
      held: true,
      claimed: 1,
    });
  }, 60_000);

  test("a judged reply in a thread the agent took part in goes with the buffer's purge past its time", async () => {
    expect(await purgedThenClaimed("m1_engaged", pastBuffer, true)).toEqual({
      held: false,
      claimed: 0,
    });
  }, 60_000);

  test("an overheard reply in a thread the agent never took part in goes with the buffer's purge past its time, unjudged", async () => {
    expect(await purgedThenClaimed("overheard", pastBuffer)).toEqual({
      held: false,
      claimed: 0,
    });
  }, 60_000);

  test("a reply of work going on (m1_to_task) is given up past the buffer's time", async () => {
    expect(await purgedThenClaimed("m1_to_task", pastBuffer)).toEqual({
      held: false,
      claimed: 0,
    });
  }, 60_000);
});

describe("a new runtime's first poll ending the turns another runtime holds", () => {
  const gone = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const asking = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-12-13T00:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  const entry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called" as const,
    requester: { kind: "user" as const, id: "U0FIRSTPOLL" },
    takeBy: at(30_000),
    now,
  });

  test("a topic's turn the asking runtime takes after the topic is picked and before its update stays leased: nothing ends, and its report is recorded", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const secret = key();
    const queue = createPostgresConversationTurnQueue(db, secret);
    const lease = (runtimeId: typeof gone, ms: number) =>
      queue.lease({
        runtimeId,
        now: at(ms),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
    const first = await fixture.turn();
    const behind = await fixture.turn(first);
    await queue.enqueue(first, entry());
    await queue.enqueue(behind, entry());
    const held = await lease(gone, 0);
    if (held === null) throw new Error("not taken");
    expect(held.turn_id).toBe(first.turn_id);

    // The topic is picked while the gone runtime holds its turn; before the
    // update's transaction that turn is reported and the asker leases the
    // next one of the same topic.
    let taken: Awaited<ReturnType<typeof lease>> | undefined;
    let crossed = false;
    const across = new Proxy(db, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop === "transaction" && !crossed) {
          return async (...args: Parameters<Database["transaction"]>) => {
            crossed = true;
            expect(
              await queue.report({
                turnId: held.turn_id,
                leaseId: held.lease_id,
                runtimeId: gone,
                result: { outcome: "completed", text: "the answer" },
                now: at(1_000),
              }),
            ).toBe("recorded");
            taken = await lease(asking, 1_000);
            return target.transaction(...args);
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const ended = await createPostgresConversationTurnQueue(
      across,
      secret,
    ).endHeldByOthers({ runtimeId: asking, now: at(1_000) });

    expect(crossed).toBe(true);
    if (taken === undefined || taken === null) throw new Error("not taken");
    expect(taken.turn_id).toBe(behind.turn_id);
    expect(ended).toEqual([]);
    expect(await queue.outcome(behind.turn_id, at(2_000))).toBe("pending");
    expect(
      await queue.report({
        turnId: taken.turn_id,
        leaseId: taken.lease_id,
        runtimeId: asking,
        result: { outcome: "completed", text: "the answer" },
        now: at(2_000),
      }),
    ).toBe("recorded");
  }, 60_000);
});

describe("a lease that ends with its turn's model call in flight", () => {
  const gone = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const asking = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const expired = { outcome: "failed", reason: "lease_expired" } as const;
  const USAGE = {
    model: MODEL,
    inputTokens: 900,
    outputTokens: 40,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "standard",
    inferenceGeo: "unknown",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: false,
  } as const;
  type Queue = ReturnType<typeof createPostgresConversationTurnQueue>;
  type Held = NonNullable<Awaited<ReturnType<Queue["lease"]>>>;

  // How the lease ends; each answers when.
  const ENDS: [string, (q: Queue, held: Held, at: Date) => Promise<Date>][] = [
    [
      "its runtime's beats stopped",
      async (queue, held, leasedAt) => {
        const beatAt = new Date(leasedAt.getTime() + 1_000);
        expect(
          await queue.beat({
            runtimeId: gone,
            leases: [{ turnId: held.turn_id, leaseId: held.lease_id }],
            now: beatAt,
            beatLeaseMs: CONVERSATION_TURN_BEAT_LEASE_MS,
          }),
        ).toEqual({ lost: [], expired: [] });
        const endedAt = new Date(
          beatAt.getTime() + CONVERSATION_TURN_BEAT_LEASE_MS,
        );
        expect(await queue.outcome(held.turn_id, endedAt)).toEqual(expired);
        return endedAt;
      },
    ],
    [
      "a new runtime's first poll ended it",
      async (queue, held, leasedAt) => {
        const endedAt = new Date(leasedAt.getTime() + 1_000);
        expect(
          await queue.endHeldByOthers({ runtimeId: asking, now: endedAt }),
        ).toEqual([gone]);
        expect(await queue.outcome(held.turn_id, endedAt)).toEqual(expired);
        return endedAt;
      },
    ],
  ];

  describe.each(ENDS)("when %s", (_how, ends) => {
    // A topic's turn leased to the gone runtime, its first call granted and
    // unanswered, and the topic's next turn waiting behind it.
    async function scene() {
      const { client, db } = await database();
      const fixture = await conversationTurnQueueFixture(db);
      const queue = createPostgresConversationTurnQueue(db, key());
      const calls = createPostgresConversationCalls(db);
      const base = await fixture.turn();
      const dying = await permitted(db, base, 180_000);
      const next = await permitted(db, base, 180_000);
      // Leased by the wall clock: the database's judges a permit.
      const leasedAt = new Date();
      for (const { turn } of [dying, next]) {
        await queue.enqueue(turn, {
          inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
          attempt: 1,
          priorityClass: "called",
          requester: { kind: "user", id: "U0LEASEEND" },
          takeBy: new Date(leasedAt.getTime() + 30_000),
          now: leasedAt,
        });
      }
      const lease = (runtimeId: typeof gone, now: Date) =>
        queue.lease({ runtimeId, now, leaseMs: CONVERSATION_TURN_LEASE_MS });
      const held = await lease(gone, leasedAt);
      if (held?.turn_id !== dying.turn.turn_id) throw new Error("not taken");
      const grant = (plain: string, exchangeId: string) => {
        const callId = conversationCallIdSchema.parse(crypto.randomUUID());
        return calls
          .authorizeTurnCallAtomic({
            tokenHash: hashConversationCallToken(plain),
            exchangeId,
            callId,
            reserveFor: () => ({
              reserve: conversationCallReserve(LIMITS),
              unmetered: false,
              pricedBy: "table",
            }),
          })
          .then(({ outcome }) => ({ outcome, callId }));
      };
      const exchangeId = crypto.randomUUID();
      const call = await grant(dying.plain, exchangeId);
      expect(call.outcome).toBe("ok");
      const rowsOf = async (turnId: string) => ({
        calls: (
          await client.query<{ state: string; [column: string]: unknown }>(
            "SELECT id, state, exchange_id, attempt, ended_at IS NOT NULL AS ended, cost_usd::float8 AS cost_usd FROM conversation_calls WHERE conversation_turn_id = $1 ORDER BY id",
            [turnId],
          )
        ).rows,
        permits: (
          await client.query(
            "SELECT calls, expires_at <= now() AS lapsed FROM conversation_turn_permits WHERE turn_id = $1",
            [turnId],
          )
        ).rows,
        reservations: (
          await client.query<{ state: string; [column: string]: unknown }>(
            "SELECT r.call_id, r.state, r.unknown_at IS NOT NULL AS unknown FROM budget_reservations r JOIN conversation_calls c ON c.id::text = r.call_id WHERE c.conversation_turn_id = $1 ORDER BY r.call_id",
            [turnId],
          )
        ).rows,
      });
      return {
        client,
        queue,
        dying,
        next,
        call: { ...call, exchangeId },
        grant,
        lease,
        rowsOf,
        end: () => ends(queue, held, leasedAt),
        report: (callId: typeof call.callId, of = exchangeId) =>
          calls.settleAtomic({
            callId,
            exchangeId: of,
            usage: USAGE,
            priceFor: () => ({ costUsd: 0.0021, pricedBy: "table" }),
          }),
      };
    }

    test("the call is timed out in the transaction that ends the lease: none of the turn's is in flight once the lease has ended, its permit grants nothing more, and the topic's next turn goes at once", async () => {
      const s = await scene();
      const turnId = s.dying.turn.turn_id;

      const endedAt = await s.end();

      const { calls, permits } = await s.rowsOf(turnId);
      expect(calls.map((row) => row.state)).toEqual(["timed_out"]);
      expect(permits).toEqual([{ calls: 1, lapsed: true }]);
      const together = await s.client.query(
        "SELECT q.xmin::text = c.xmin::text AS same FROM conversation_turn_queue q, conversation_calls c WHERE q.turn_id = $1 AND c.id = $2",
        [turnId, s.call.callId],
      );
      expect(together.rows).toEqual([{ same: true }]);
      // Neither the proxy's regrant of the call nor a new call of the turn.
      for (const exchangeId of [s.call.exchangeId, crypto.randomUUID()]) {
        expect((await s.grant(s.dying.plain, exchangeId)).outcome).toBe(
          "invalid_token",
        );
      }
      expect((await s.lease(asking, endedAt))?.turn_id).toBe(
        s.next.turn.turn_id,
      );
    }, 60_000);

    test("nothing of the turn is deleted: its call, permit and held reservation stay, the call's state and end and the permit's end alone changed", async () => {
      const s = await scene();
      const turnId = s.dying.turn.turn_id;
      const before = await s.rowsOf(turnId);
      expect(before).toEqual({
        calls: [
          {
            id: s.call.callId,
            state: "in_flight",
            exchange_id: s.call.exchangeId,
            attempt: 1,
            ended: false,
            cost_usd: null,
          },
        ],
        permits: [{ calls: 1, lapsed: false }],
        reservations: [
          { call_id: s.call.callId, state: "reserved", unknown: false },
        ],
      });

      await s.end();

      expect(await s.rowsOf(turnId)).toEqual({
        calls: [{ ...before.calls[0], state: "timed_out", ended: true }],
        permits: [{ calls: 1, lapsed: true }],
        // Held as of unknown end, for the report or the reconciler.
        reservations: [
          { call_id: s.call.callId, state: "reserved", unknown: true },
        ],
      });
    }, 60_000);

    test("the turn's calls not in flight are left as they were: one still reserved keeps its state and a reservation of no unknown end, and one settled its cost", async () => {
      const s = await scene();
      const turnId = s.dying.turn.turn_id;
      const answered = crypto.randomUUID();
      const settled = await s.grant(s.dying.plain, answered);
      expect(settled.outcome).toBe("ok");
      expect(await s.report(settled.callId, answered)).toMatchObject({
        outcome: "settled",
      });
      // A turn's call is written in flight, so the row is set reserved here,
      // as its check has one: bound to no exchange and not started.
      const reserved = await s.grant(s.dying.plain, crypto.randomUUID());
      expect(reserved.outcome).toBe("ok");
      await s.client.query(
        "UPDATE conversation_calls SET state = 'reserved', exchange_id = NULL, started_at = NULL WHERE id = $1",
        [reserved.callId],
      );
      const of = async (callId: string) => {
        const rows = await s.rowsOf(turnId);
        return {
          call: rows.calls.find((row) => row.id === callId),
          reservation: rows.reservations.find((row) => row.call_id === callId),
        };
      };
      const before = {
        reserved: await of(reserved.callId),
        settled: await of(settled.callId),
      };
      expect(before).toEqual({
        reserved: {
          call: expect.objectContaining({ state: "reserved", ended: false }),
          reservation: {
            call_id: reserved.callId,
            state: "reserved",
            unknown: false,
          },
        },
        settled: {
          call: expect.objectContaining({ state: "settled", cost_usd: 0.0021 }),
          reservation: {
            call_id: settled.callId,
            state: "settled",
            unknown: false,
          },
        },
      });

      await s.end();

      expect(await of(s.call.callId)).toEqual({
        call: expect.objectContaining({ state: "timed_out", ended: true }),
        reservation: {
          call_id: s.call.callId,
          state: "reserved",
          unknown: true,
        },
      });
      expect(await of(reserved.callId)).toEqual(before.reserved);
      expect(await of(settled.callId)).toEqual(before.settled);
    }, 60_000);

    test("the model's late report is cost alone: the call is settled at what it says, and the ended turn, the next turn's lease, its permit's count and its call in flight stay as they were", async () => {
      const s = await scene();
      const endedAt = await s.end();
      const taken = await s.lease(asking, endedAt);
      if (taken?.turn_id !== s.next.turn.turn_id) throw new Error("not taken");
      const nextCall = await s.grant(s.next.plain, crypto.randomUUID());
      expect(nextCall.outcome).toBe("ok");
      const after = await s.rowsOf(s.next.turn.turn_id);
      expect(after.calls.map((row) => row.state)).toEqual(["in_flight"]);
      expect(after.permits).toEqual([{ calls: 1, lapsed: false }]);

      expect(await s.report(s.call.callId)).toMatchObject({
        outcome: "settled",
        costUsd: 0.0021,
      });

      const { calls, reservations } = await s.rowsOf(s.dying.turn.turn_id);
      expect(calls).toMatchObject([{ state: "settled", cost_usd: 0.0021 }]);
      expect(reservations.map((row) => row.state)).toEqual(["settled"]);
      const later = new Date(endedAt.getTime() + 1_000);
      expect(await s.queue.outcome(s.dying.turn.turn_id, later)).toEqual(
        expired,
      );
      expect(await s.queue.outcome(taken.turn_id, later)).toBe("pending");
      expect(await s.rowsOf(s.next.turn.turn_id)).toEqual(after);
      expect(await s.lease(asking, later)).toBeNull();
    }, 60_000);
  });
});

describe("a routine's run in the database's queue", () => {
  const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
  const now = new Date("2026-12-15T00:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  const mentionEntry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "called" as const,
    requester: { kind: "user" as const, id: "U0QUEUE" },
    takeBy: at(30_000),
    now,
  });
  const runEntry = () => ({
    inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
    attempt: 1,
    priorityClass: "scheduled" as const,
    requester: { kind: "routine" as const, id: crypto.randomUUID() },
    takeBy: at(30_000),
    now,
    origin: "routine_run" as const,
  });

  test("its end is a timed change only once it stands at the front of its topic's line, its take time from then", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const mention = await fixture.turn();
    await queue.enqueue(mention, mentionEntry());
    const run = await fixture.turn(mention, "routine_run");
    await queue.enqueue(run, runEntry());
    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (taken === null) throw new Error("not taken");
    // Its own take time is past long before the lease's end: no time yet.
    expect(await queue.nextTimedChange?.()).toEqual(
      at(CONVERSATION_TURN_LEASE_MS),
    );
    expect(await queue.outcome(run.turn_id, at(60_000))).toBe("pending");

    await queue.report({
      turnId: taken.turn_id,
      leaseId: taken.lease_id,
      runtimeId,
      result: { outcome: "completed", text: "answer" },
      now: at(60_000),
    });
    expect(await queue.nextTimedChange?.()).toEqual(at(90_000));
    expect(await queue.outcome(run.turn_id, at(89_999))).toBe("pending");
    expect(await queue.outcome(run.turn_id, at(90_000))).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
  }, 60_000);

  test("one that comes to the front under its topic's lock is not handed out: the m2 turn the head query saw there ends untaken, sealed under another key, and the run stays queued", async () => {
    const { db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const mention = await fixture.turn();
    await createPostgresConversationTurnQueue(db, key()).enqueue(
      mention,
      mentionEntry(),
    );
    const queue = createPostgresConversationTurnQueue(db, key());
    const run = await fixture.turn(mention, "routine_run");
    await queue.enqueue(run, runEntry());

    const taken = await queue.lease({
      runtimeId,
      now,
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    expect(taken?.turn_id ?? null).toBeNull();
    expect(await queue.outcome(mention.turn_id, now)).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
    expect(await queue.outcome(run.turn_id, now)).toBe("pending");
  }, 60_000);

  test("one whose take_by is later than its take time from the front waits to its take_by", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const run = await fixture.turn(undefined, "routine_run");
    await queue.enqueue(run, runEntry());
    await client.query(
      "UPDATE conversation_turn_queue SET take_by = $1 WHERE turn_id = $2",
      [at(90_000).toISOString(), run.turn_id],
    );
    expect(await queue.nextTimedChange?.()).toEqual(at(90_000));
    expect(await queue.outcome(run.turn_id, at(89_999))).toBe("pending");
    expect(await queue.outcome(run.turn_id, at(90_000))).toEqual({
      outcome: "failed",
      reason: "not_taken",
    });
  }, 60_000);

  test("its input's attempt is queued once: a second is a duplicate and adds no row", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const first = await fixture.turn(undefined, "routine_run");
    const entry = runEntry();
    expect(await queue.enqueue(first, entry)).toBe("queued");
    const again = await fixture.turn(first, "routine_run");
    expect(await queue.enqueue(again, entry)).toBe("duplicate");
    const rows = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM conversation_turn_queue WHERE input_id = $1",
      [entry.inputId],
    );
    expect(rows.rows[0]?.n).toBe(1);
  }, 60_000);

  test("lowering the agent's rollout leaves it queued while the mention beside it ends; an emergency stop of its channel ends it too", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const mention = await fixture.turn();
    await queue.enqueue(mention, mentionEntry());
    const run = await fixture.turn(undefined, "routine_run");
    await queue.enqueue(run, runEntry());
    const states = async () =>
      (
        await client.query<{ id: string; turn: string; queued: string }>(
          `SELECT t.id, t.state AS turn, q.state AS queued
           FROM conversation_turns t
           JOIN conversation_turn_queue q ON q.turn_id = t.id
           WHERE t.id = ANY($1::uuid[]) ORDER BY q.seq`,
          [[mention.turn_id, run.turn_id]],
        )
      ).rows;

    expect(
      await endUnstartedAgentTurns(db, run.scope.agent_id, "rollout_lowered"),
    ).toEqual([mention.turn_id]);
    expect(await states()).toEqual([
      { id: mention.turn_id, turn: "no_decision", queued: "ended" },
      { id: run.turn_id, turn: "running", queued: "queued" },
    ]);

    await stopChannelConversationTurns(
      db,
      {
        workspaceId: run.scope.workspace_id,
        agentId: run.scope.agent_id,
        channelId: "C0QUEUE",
      },
      sql`${"T0QUEUE"}`,
    );
    expect((await states())[1]).toEqual({
      id: run.turn_id,
      turn: "no_decision",
      queued: "ended",
    });
  }, 60_000);

  test("routine_run and scheduled pass their CHECKs, and a value no release knows is still refused", async () => {
    const { client, db } = await database();
    const fixture = await conversationTurnQueueFixture(db);
    const queue = createPostgresConversationTurnQueue(db, key());
    const run = await fixture.turn(undefined, "routine_run");
    expect(await queue.enqueue(run, runEntry())).toBe("queued");
    const stored = await client.query<{ origin: string; priority: string }>(
      `SELECT t.origin, q.priority_class AS priority
       FROM conversation_turns t
       JOIN conversation_turn_queue q ON q.turn_id = t.id
       WHERE t.id = $1`,
      [run.turn_id],
    );
    expect(stored.rows).toEqual([
      { origin: "routine_run", priority: "scheduled" },
    ]);
    await expect(
      client.query(
        "UPDATE conversation_turns SET origin = 'later_source' WHERE id = $1",
        [run.turn_id],
      ),
    ).rejects.toThrow(/conversation_turns_origin_check/);
    await expect(
      client.query(
        "UPDATE conversation_turn_queue SET priority_class = 'later_class' WHERE turn_id = $1",
        [run.turn_id],
      ),
    ).rejects.toThrow(/conversation_turn_queue_priority_check/);
  }, 60_000);
});
