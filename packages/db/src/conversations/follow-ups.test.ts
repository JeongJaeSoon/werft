import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  type UserId,
} from "@werft-ai/contracts";
import { type FollowUpArmInput, SecretKey } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { deleteConversationRecords } from "../surface/conversation-records.ts";
import {
  type FollowUpWorld,
  followUpArmInput,
  followUpQueuedTry,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";

describe("follow-ups", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let topicId: ConversationTopicId;
  const store = () => createPostgresFollowUpStore(db);

  async function armed(
    turnId: ConversationTurnId,
    overrides: Partial<FollowUpArmInput> = {},
  ) {
    const result = await store().armAtomic(
      followUpArmInput(world, turnId, overrides),
    );
    if (result.outcome !== "armed") throw new Error(result.outcome);
    return result;
  }

  const rows = async () =>
    (
      await client.query<{
        id: string;
        topic_id: string;
        state: string;
        note: string | null;
        end_reason: string | null;
        ended_by_user_id: string | null;
        ended: boolean;
      }>(
        `SELECT id, topic_id, state, note, end_reason, ended_by_user_id,
           ended_at IS NOT NULL AS ended
         FROM conversation_follow_ups ORDER BY created_at, state`,
      )
    ).rows;

  async function newUser(): Promise<UserId> {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [id, `${id}@example.invalid`],
    );
    return id as UserId;
  }

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    topicId = await followUpThread(db, world, "1700000000.000100");
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  test("a set writes one pending follow-up in the arming turn's place, due its minutes after the database's now", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    const result = await armed(turnId, { afterMinutes: 90 });
    expect(result.replacedNote).toBeNull();
    expect(result.followUp).toMatchObject({
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      conversationId: world.conversationId,
      topicId,
      armedTurnId: turnId,
      askedBy: { kind: "slack_user", id: "U0ASKER" },
      sourceTs: "1700000000.000200",
      note: "check whether the pull request merged",
      state: "pending",
      endReason: null,
      endedAt: null,
    });
    const gap = await client.query<{ gap: string }>(
      "SELECT (due_at - created_at)::text AS gap FROM conversation_follow_ups",
    );
    expect(gap.rows).toEqual([{ gap: "01:30:00" }]);
  });

  test("a time sooner than the earliest is raised to one minute", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    await armed(turnId, { afterMinutes: 0.1 });
    const gap = await client.query<{ gap: string }>(
      "SELECT (due_at - created_at)::text AS gap FROM conversation_follow_ups",
    );
    expect(gap.rows).toEqual([{ gap: "00:01:00" }]);
  });

  test("a set again in the same thread replaces the pending one and hands back its note", async () => {
    const first = await armed(await followUpTurn(db, world, topicId), {
      note: "look at CI",
    });
    const second = await armed(await followUpTurn(db, world, topicId), {
      note: "look at the review",
    });
    expect(second.replacedNote).toBe("look at CI");
    expect(await rows()).toEqual([
      {
        id: first.followUp.id,
        topic_id: topicId,
        state: "replaced",
        note: null,
        end_reason: null,
        ended_by_user_id: null,
        ended: true,
      },
      {
        id: second.followUp.id,
        topic_id: topicId,
        state: "pending",
        note: "look at the review",
        end_reason: null,
        ended_by_user_id: null,
        ended: false,
      },
    ]);
  });

  test("a set in another thread of the agent leaves the first pending", async () => {
    const other = await followUpThread(db, world, "1700000000.000300");
    await armed(await followUpTurn(db, world, topicId));
    const second = await armed(await followUpTurn(db, world, other));
    expect(second.replacedNote).toBeNull();
    expect((await rows()).map((row) => row.state)).toEqual([
      "pending",
      "pending",
    ]);
  });

  test("a person cancels it once: a second cancel finds none and changes nothing", async () => {
    const { followUp } = await armed(await followUpTurn(db, world, topicId));
    const person = await newUser();
    const cancel = () =>
      store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { id: followUp.id },
        by: { kind: "person", userId: person },
      });
    expect(await cancel()).toMatchObject({
      followUp: {
        id: followUp.id,
        state: "cancelled",
        endReason: "cancelled_by_person",
        endedByUserId: person,
        note: null,
      },
      turn: "none",
    });
    const before = await client.query(
      "SELECT ended_at::text FROM conversation_follow_ups",
    );
    expect(await cancel()).toBeNull();
    expect(
      (await client.query("SELECT ended_at::text FROM conversation_follow_ups"))
        .rows,
    ).toEqual(before.rows);
  });

  test("the agent takes back its thread's pending follow-up", async () => {
    await armed(await followUpTurn(db, world, topicId));
    const taken = await store().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { agentId: world.agentId, topicId },
      by: { kind: "agent" },
    });
    expect(taken).toMatchObject({
      followUp: {
        state: "cancelled",
        endReason: "cancelled_by_agent",
        endedByUserId: null,
      },
      turn: "none",
    });
  });

  test("the agent taking back one thread's follow-up leaves its other thread's pending", async () => {
    const other = await followUpThread(db, world, "1700000000.000300");
    const mine = await armed(await followUpTurn(db, world, topicId));
    const theirs = await armed(await followUpTurn(db, world, other));
    const taken = await store().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { agentId: world.agentId, topicId },
      by: { kind: "agent" },
    });
    expect(taken?.followUp.id).toBe(mine.followUp.id);
    const states = await client.query(
      "SELECT id, state, end_reason FROM conversation_follow_ups WHERE id = ANY($1::uuid[]) ORDER BY state",
      [[mine.followUp.id, theirs.followUp.id]],
    );
    expect(states.rows).toEqual([
      {
        id: mine.followUp.id,
        state: "cancelled",
        end_reason: "cancelled_by_agent",
      },
      { id: theirs.followUp.id, state: "pending", end_reason: null },
    ]);
  });

  test("a cancel of a follow-up already replaced finds none and leaves it replaced", async () => {
    const first = await armed(await followUpTurn(db, world, topicId));
    await armed(await followUpTurn(db, world, topicId));
    expect(
      await store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { id: first.followUp.id },
        by: { kind: "person", userId: null },
      }),
    ).toBeNull();
    expect((await rows()).map((row) => row.state)).toEqual([
      "replaced",
      "pending",
    ]);
  });

  test("another workspace's call neither sets from the turn nor cancels the follow-up", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    const elsewhere = randomUUID();
    expect(
      await store().armAtomic(
        followUpArmInput(world, turnId, { workspaceId: elsewhere }),
      ),
    ).toEqual({ outcome: "unknown_turn" });
    const { followUp } = await armed(turnId);
    for (const target of [
      { id: followUp.id },
      { agentId: world.agentId, topicId },
    ]) {
      expect(
        await store().cancelAtomic({
          workspaceId: elsewhere,
          target,
          by: { kind: "agent" },
        }),
      ).toBeNull();
    }
    expect((await rows()).map((row) => row.state)).toEqual(["pending"]);
  });

  test("a delete of the conversation's records takes the follow-ups its turns set", async () => {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'admin@example.invalid', 'admin')",
      [randomUUID()],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) SELECT $1, id, 'admin' FROM users WHERE email = 'admin@example.invalid'",
      [world.workspaceId],
    );
    await armed(await followUpTurn(db, world, topicId));
    const result = await deleteConversationRecords(db, {
      conversationId: world.conversationId,
      by: "admin@example.invalid",
    });
    expect(result).toMatchObject({ outcome: "deleted" });
    expect(await rows()).toEqual([]);
  });

  test("a follow-up goes with the turn it woke", async () => {
    const { followUp } = await armed(await followUpTurn(db, world, topicId));
    const woken = await followUpTurn(db, world, topicId);
    await client.query(
      "UPDATE conversation_follow_ups SET state = 'woken', note = NULL, ended_at = now(), woken_turn_id = $2 WHERE id = $1",
      [followUp.id, woken],
    );
    await client.query("DELETE FROM conversation_turns WHERE id = $1", [woken]);
    expect(await rows()).toEqual([]);
  });

  test("a second pending follow-up in one thread is refused by the table", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    await armed(turnId);
    await expect(
      client.query(
        `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
           conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
           source_ts, due_at, note, state)
         SELECT $1, workspace_id, agent_id, conversation_id, topic_id, id,
           'slack_user', 'U0ASKER', '1700000000.000200',
           now() + interval '1 hour', 'again', 'pending'
         FROM conversation_turns WHERE id = $2`,
        [randomUUID(), turnId],
      ),
    ).rejects.toThrow(/conversation_follow_ups_pending_uniq/);
  });

  test("the table refuses a note past pending, pending with none, a due time not after its set, a reason of the wrong kind, a woken one with a reason, a pending one with an end, and states, reasons and places it does not know", async () => {
    const { followUp } = await armed(await followUpTurn(db, world, topicId));
    const woken = await followUpTurn(db, world, topicId);
    const refused = [
      ["state = 'replaced', ended_at = now()", "shape"],
      ["note = NULL", "shape"],
      ["due_at = created_at", "shape"],
      ["ended_at = now()", "shape"],
      ["state = 'dropped', note = NULL, ended_at = now()", "shape"],
      [
        "state = 'dropped', note = NULL, ended_at = now(), end_reason = 'cancelled_by_agent'",
        "shape",
      ],
      [
        "state = 'cancelled', note = NULL, ended_at = now(), end_reason = 'server_down'",
        "shape",
      ],
      ["end_reason = 'server_down'", "shape"],
      [
        "state = 'dropped', note = NULL, ended_at = now(), end_reason = 'server_down', ended_by_user_id = gen_random_uuid()",
        "shape",
      ],
      ["state = 'woken', note = NULL, ended_at = now()", "shape"],
      [
        `state = 'woken', note = NULL, ended_at = now(), woken_turn_id = '${woken}', end_reason = 'server_down'`,
        "shape",
      ],
      [
        "state = 'sleeping', note = NULL, ended_at = now(), end_reason = 'server_down'",
        "state",
      ],
      [
        "state = 'dropped', note = NULL, ended_at = now(), end_reason = 'tired'",
        "end_reason",
      ],
      ["source_ts = 'yesterday'", "source"],
      ["note = repeat('x', 4001)", "note"],
      ["asked_by_kind = 'slack_bot'", "asked_by"],
    ] as const;
    for (const [set, check] of refused) {
      await expect(
        client.query(
          `UPDATE conversation_follow_ups SET ${set} WHERE id = $1`,
          [followUp.id],
        ),
      ).rejects.toMatchObject({
        code: "23514",
        constraint: `conversation_follow_ups_${check}_check`,
      });
    }
    expect((await rows()).map((row) => row.state)).toEqual(["pending"]);
  });

  test("a cancelled follow-up may keep the turn it woke", async () => {
    const person = await newUser();
    const other = await followUpThread(db, world, "1700000000.000300");
    const cases = [
      {
        topic: topicId,
        reason: "cancelled_by_person",
        endedBy: person,
      },
      { topic: other, reason: "cancelled_by_agent", endedBy: null },
    ] as const;
    for (const { topic, reason, endedBy } of cases) {
      const { followUp } = await armed(await followUpTurn(db, world, topic));
      const woken = await followUpTurn(db, world, topic);
      await client.query(
        `UPDATE conversation_follow_ups
         SET state = 'cancelled', note = NULL, ended_at = now(),
           end_reason = $2, ended_by_user_id = $3, woken_turn_id = $4
         WHERE id = $1`,
        [followUp.id, reason, endedBy, woken],
      );
      const row = await client.query(
        `SELECT state, note, end_reason, ended_by_user_id, woken_turn_id
         FROM conversation_follow_ups WHERE id = $1`,
        [followUp.id],
      );
      expect(row.rows).toEqual([
        {
          state: "cancelled",
          note: null,
          end_reason: reason,
          ended_by_user_id: endedBy,
          woken_turn_id: woken,
        },
      ]);
    }
  });

  describe("a follow-up ended while its turn is in its thread's line", () => {
    /** The follow-up with the turn it woke, as the wake leaves it. */
    async function wokenTry() {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const turnId = await followUpTurn(db, world, topicId);
      await client.query(
        "UPDATE conversation_follow_ups SET woken_turn_id = $2 WHERE id = $1",
        [followUp.id, turnId],
      );
      await client.query(
        `INSERT INTO conversation_turn_permits (turn_id, token_hash, root_kind,
           connection_id, path, model, max_tokens, max_request_bytes, call_key,
           expires_at)
         VALUES ($1, $2, 'none', 'conn-messages', '/v1/messages',
           'claude-haiku-4-5', 256, 4096, $3, now() + interval '3 minutes')`,
        [turnId, randomBytes(32), `${turnId}:m2`],
      );
      return { followUp, turnId };
    }
    const cancelBy = (id: string, userId: UserId | null) =>
      store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { id },
        by: { kind: "person", userId },
      });
    const tryOf = async (turnId: string) =>
      (
        await client.query(
          `SELECT t.state, t.end_reason, q.state AS queue_state,
             q.outcome->>'reason' AS queue_reason,
             q.turn_ciphertext IS NULL AS unsealed,
             p.expires_at <= now() AS permit_over
           FROM conversation_turns t
           LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
           JOIN conversation_turn_permits p ON p.turn_id = t.id
           WHERE t.id = $1`,
          [turnId],
        )
      ).rows;
    const queue = () =>
      createPostgresConversationTurnQueue(
        db,
        SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
      );
    const leased = () =>
      queue().lease({
        runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
        now: new Date(),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });

    test("one waiting there is ended unrun with the cancel: the follow-up cancelled, its note gone, the answer stopped, and no runtime is handed the turn", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
      });
      const person = await newUser();
      expect(await cancelBy(followUp.id, person)).toMatchObject({
        followUp: {
          id: followUp.id,
          state: "cancelled",
          endReason: "cancelled_by_person",
          endedByUserId: person,
          note: null,
          wokenTurnId: turnId,
        },
        turn: "stopped",
      });
      expect(await tryOf(turnId)).toEqual([
        {
          state: "no_decision",
          end_reason: "interrupted",
          queue_state: "ended",
          queue_reason: "interrupted",
          unsealed: true,
          permit_over: true,
        },
      ]);
      expect(await leased()).toBeNull();
      expect(await cancelBy(followUp.id, person)).toBeNull();
    });

    test("one written and not queued yet is ended too, so its writer queues nothing", async () => {
      const { followUp, turnId } = await wokenTry();
      expect(await cancelBy(followUp.id, null)).toMatchObject({
        followUp: { state: "cancelled", note: null },
        turn: "stopped",
      });
      expect(await tryOf(turnId)).toEqual([
        {
          state: "no_decision",
          end_reason: "interrupted",
          queue_state: null,
          queue_reason: null,
          unsealed: true,
          permit_over: true,
        },
      ]);
    });

    test("one a runtime holds runs to its end, and the answer says already_started: the follow-up is cancelled at once all the same, its note gone, still naming that turn", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
        state: "leased",
      });
      const person = await newUser();
      expect(await cancelBy(followUp.id, person)).toMatchObject({
        followUp: {
          id: followUp.id,
          state: "cancelled",
          endReason: "cancelled_by_person",
          endedByUserId: person,
          note: null,
          wokenTurnId: turnId,
        },
        turn: "already_started",
      });
      expect(await tryOf(turnId)).toEqual([
        {
          state: "running",
          end_reason: null,
          queue_state: "leased",
          queue_reason: null,
          unsealed: true,
          permit_over: false,
        },
      ]);
    });

    test("a try the line ended before the cancel is left as it ended, and the answer says none", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
        ended: "not_taken",
      });
      expect(await cancelBy(followUp.id, null)).toMatchObject({
        followUp: { state: "cancelled" },
        turn: "none",
      });
      expect(await tryOf(turnId)).toMatchObject([
        { state: "running", queue_state: "ended", queue_reason: "not_taken" },
      ]);
    });

    test("the turn a person's cancel left running sets no next follow-up: cancelled_by_person, and nothing is written", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
        state: "leased",
      });
      await cancelBy(followUp.id, await newUser());
      expect(await store().armAtomic(followUpArmInput(world, turnId))).toEqual({
        outcome: "cancelled_by_person",
      });
      expect((await rows()).map((row) => row.state)).toEqual(["cancelled"]);
      // A person calling the agent there again sets one as ever.
      await armed(await followUpTurn(db, world, topicId));
      expect((await rows()).map((row) => row.state)).toEqual([
        "cancelled",
        "pending",
      ]);
    });

    test("the agent's own take-back does not shut its running turn out: that turn sets the next one", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
        state: "leased",
      });
      expect(
        await store().cancelAtomic({
          workspaceId: world.workspaceId,
          target: { agentId: world.agentId, topicId },
          by: { kind: "agent" },
        }),
      ).toMatchObject({
        followUp: { state: "cancelled", endReason: "cancelled_by_agent" },
        turn: "already_started",
      });
      expect(
        (await store().armAtomic(followUpArmInput(world, turnId))).outcome,
      ).toBe("armed");
    });

    const notes = async () =>
      Object.fromEntries(
        (await rows()).map((row) => [row.id, [row.state, row.note]]),
      );

    test("a set by another turn replaces one whose turn waits there: that try is ended unrun as a cancel ends it, no runtime is handed it, and the new one alone is pending", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
      });
      const next = await armed(await followUpTurn(db, world, topicId), {
        note: "the next note",
      });
      expect(next.replacedNote).toBe("check whether the pull request merged");
      expect(await tryOf(turnId)).toEqual([
        {
          state: "no_decision",
          end_reason: "interrupted",
          queue_state: "ended",
          queue_reason: "interrupted",
          unsealed: true,
          permit_over: true,
        },
      ]);
      expect(await leased()).toBeNull();
      expect(await notes()).toEqual({
        [followUp.id]: ["replaced", null],
        [next.followUp.id]: ["pending", "the next note"],
      });
    });

    test("a set by another turn replaces one whose turn was written and not queued yet: that turn is ended too", async () => {
      const { followUp, turnId } = await wokenTry();
      const next = await armed(await followUpTurn(db, world, topicId));
      expect(await tryOf(turnId)).toMatchObject([
        { state: "no_decision", end_reason: "interrupted", permit_over: true },
      ]);
      expect(await notes()).toMatchObject({
        [followUp.id]: ["replaced", null],
        [next.followUp.id]: ["pending", expect.any(String)],
      });
    });

    test("the woken turn a runtime holds sets the next one itself: it replaces the follow-up that woke it and runs on untouched", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
        state: "leased",
      });
      const next = await armed(turnId, { note: "the next note" });
      expect(next.replacedNote).toBe("check whether the pull request merged");
      expect(await tryOf(turnId)).toEqual([
        {
          state: "running",
          end_reason: null,
          queue_state: "leased",
          queue_reason: null,
          unsealed: true,
          permit_over: false,
        },
      ]);
      expect(await notes()).toEqual({
        [followUp.id]: ["replaced", null],
        [next.followUp.id]: ["pending", "the next note"],
      });
    });
  });

  test("a time too far to be a date is refused as bad_time and writes no row", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    for (const afterMinutes of [Number.POSITIVE_INFINITY, 1e15]) {
      expect(
        await store().armAtomic(
          followUpArmInput(world, turnId, { afterMinutes }),
        ),
      ).toEqual({ outcome: "bad_time" });
    }
    const count = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM conversation_follow_ups",
    );
    expect(count.rows).toEqual([{ n: 0 }]);
  });
});
