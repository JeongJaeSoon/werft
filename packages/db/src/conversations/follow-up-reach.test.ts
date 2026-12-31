import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import {
  type FollowUpRecord,
  type FollowUpWakeInput,
  hashConversationCallToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { cleanupKeepOf } from "../sessions/cleanup-keep.ts";
import { putAway } from "../sessions/index.ts";
import {
  createPostgresLateFollowUps,
  createPostgresToldFollowUps,
} from "../surface/follow-up-notices.ts";
import { slackSessionCloseParticipation } from "../surface/session-close-participation.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpPlace,
  followUpSession,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { idOf, person } from "../testing/people.ts";
import { dropFollowUpsOfAgent } from "./follow-up-wake.ts";
import { insertHiddenConversation } from "./hidden-conversation-rows.ts";

const THREAD_TS = "1700000000.000100";
const MINUTE = 60_000;

// Whom and what a due follow-up may still speak to, days after it was asked
// for: the person, their thread and the session that is its work.
describe("what a due follow-up may still reach", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let bindingId: string;
  let threads = 0;

  /** One due `agoMs` ago in a thread of its own, asked for by `userId`. */
  async function due(
    options: { userId?: string; threadTs?: string; agoMs?: number } = {},
  ): Promise<FollowUpRecord> {
    threads += 1;
    const topic = await followUpThread(
      db,
      world,
      options.threadTs ?? `1700000100.${String(threads).padStart(6, "0")}`,
    );
    const turnId = await followUpTurn(db, world, topic);
    const armed = await followUpArm(
      db,
      followUpArmInput(world, turnId, {
        ...(options.userId === undefined
          ? {}
          : { askedBy: { kind: "user", id: options.userId } }),
      }),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await endedConversationTurn(db, {
      turnId,
      end: {
        state: "decided",
        decision: "no_reply",
        reason: null,
        answer: null,
      },
    });
    await followUpDueSince(db, armed.followUp.id, options.agoMs ?? MINUTE);
    return armed.followUp;
  }

  const wake = async (
    followUp: Pick<FollowUpRecord, "id">,
    overrides: Partial<FollowUpWakeInput> = {},
  ) => {
    const turnId = randomUUID() as ConversationTurnId;
    const woke = await createPostgresToldFollowUps(db).wakeAtomic({
      id: followUp.id,
      workspaceId: world.workspaceId,
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      late: false,
      dryRun: false,
      turn: {
        turnId,
        tokenHash: hashConversationCallToken(randomUUID()),
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        model: "claude-haiku-4-5",
        maxTokens: 256,
        maxRequestBytes: 4_096,
        callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
        ttlMs: 180_000,
      },
      claimMs: MINUTE,
      ...overrides,
    });
    return "reason" in woke ? woke.reason : woke.outcome;
  };

  /** What it left behind: the row's end, the agent's turns, lines to Slack. */
  const left = async (id: string) =>
    (
      await client.query(
        `SELECT state, end_reason, note,
           (SELECT count(*)::int FROM conversation_turns
             WHERE requester_kind = 'agent') AS turns,
           (SELECT count(*)::int FROM slack_outbox) AS lines
         FROM conversation_follow_ups WHERE id = $1`,
        [id],
      )
    ).rows[0];
  const closedAs = (reason: string) => ({
    state: "dropped",
    end_reason: reason,
    note: null,
    turns: 0,
    lines: 0,
  });

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    bindingId = (await followUpPlace(db, world)).bindingId;
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const member = async () =>
    idOf(await person(db, world.workspaceId, "member"));

  test("one due before any was woken is closed as missed, its thread told nothing, however soon after; one due since wakes", async () => {
    const missed = await due();
    await client.query(
      "UPDATE conversation_follow_ups SET wakes_since = now() WHERE id = $1",
      [missed.id],
    );
    expect(await wake(missed)).toBe("server_down");
    expect(await left(missed.id)).toEqual(closedAs("server_down"));

    // Long past, where one missed since would have a grey line.
    const long = await due({ agoMs: 3 * 24 * 60 * MINUTE });
    await client.query(
      "UPDATE conversation_follow_ups SET wakes_since = now() WHERE id = $1",
      [long.id],
    );
    expect(
      await createPostgresLateFollowUps(db)(long, {
        attempt: 1,
        block: null,
        asker: null,
        sharing: "internal",
        dryRun: false,
        claimMs: MINUTE,
      }),
    ).toEqual({ outcome: "dropped", reason: "server_down", line: null });
    expect(await left(long.id)).toEqual(closedAs("server_down"));

    expect(await wake(await due())).toBe("issued");
  });

  test("an asker no longer active in the workspace is woken for no more, in a public channel too; one who only left the public channel still is", async () => {
    const gone = await member();
    const followUp = await due({ userId: gone });
    await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
      gone,
    ]);
    expect(await wake(followUp)).toBe("asker_gone");
    expect(await left(followUp.id)).toEqual(closedAs("asker_gone"));

    const removed = await member();
    const theirs = await due({ userId: removed });
    await client.query("DELETE FROM memberships WHERE user_id = $1", [removed]);
    expect(await wake(theirs)).toBe("asker_gone");

    // A public channel asks nobody whether they are in it.
    const away = await due({ userId: await member() });
    expect(await wake(away, { asker: "not_member" })).toBe("issued");
  });

  test("a channel made private since asks whether the asker is in it: one who is not is woken for no more, one who is still is", async () => {
    const userId = await member();
    const out = await due({ userId });
    const within = await due({ userId });
    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'private_channel' WHERE id = $1",
      [bindingId],
    );
    expect(await wake(out, { asker: "not_member" })).toBe("asker_gone");
    expect(await left(out.id)).toEqual(closedAs("asker_gone"));
    expect(await wake(within, { asker: "member" })).toBe("issued");
  });

  test("an agent deleted since is woken no more: its reminder ends with it, and one an earlier release left open ends when it is due", async () => {
    const leftOpen = await due();
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [world.agentId, await member()],
    );
    expect(await wake(leftOpen)).toBe("agent_stopped");
    expect(await left(leftOpen.id)).toEqual(closedAs("agent_stopped"));

    await client.query(
      "UPDATE agents SET status = 'active', deleted_at = NULL, deleted_by = NULL WHERE id = $1",
      [world.agentId],
    );
    const ended = await due();
    await dropFollowUpsOfAgent(db, world, "agent_stopped");
    expect(await wake(ended)).toBe("gone");
    expect(await left(ended.id)).toEqual(closedAs("agent_stopped"));
  });

  test("an asker the agent is no longer for is woken for no more, linked to Werft or not", async () => {
    const linked = await due({ userId: await member() });
    const unlinked = await due();
    await client.query(
      `INSERT INTO agent_usage (workspace_id, agent_id, scope)
       VALUES ($1, $2, 'private')
       ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`,
      [world.workspaceId, world.agentId],
    );
    for (const followUp of [linked, unlinked]) {
      expect(await wake(followUp)).toBe("asker_gone");
      expect(await left(followUp.id)).toEqual(closedAs("asker_gone"));
    }
  });

  const cleanedUp = (sessionId: string) =>
    client.query(
      `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
         last_used_at, notified_at, slack_notice, notice_settled_at,
         delete_after, deleted_at, purge_after)
       VALUES ($1, 'deleted', gen_random_uuid(), 90,
         now() - interval '98 days', now() - interval '8 days', 'sent',
         now() - interval '8 days', now() - interval '1 day', now(),
         now() + interval '7 days')`,
      [sessionId],
    );

  /** "Only me", as a share change writes it. */
  const narrowed = (sessionId: string) =>
    client.query(
      `INSERT INTO session_shares (session_id, owner_id, workspace_id, scope, revision)
       SELECT id, owner_id, workspace_id, 'private', 1 FROM sessions WHERE id = $1`,
      [sessionId],
    );

  test.each([
    ["narrowed to its person alone", narrowed],
    [
      "taken off its thread",
      (sessionId: string) =>
        client.query(
          "UPDATE session_links SET revoked_at = now() WHERE session_id = $1",
          [sessionId],
        ),
    ],
    ["hidden by the cleanup", cleanedUp],
    [
      "hidden by an owner",
      (sessionId: string) =>
        putAway(db, {
          cause: "person_hid",
          hiddenId: randomUUID(),
          sessions: [{ sessionId, relation: "own" }],
        }),
    ],
  ])("the thread's session %s closes it", async (_what, change) => {
    const sessionId = await followUpSession(db, world, THREAD_TS, 5 * MINUTE);
    const followUp = await due({ threadTs: THREAD_TS });
    await change(sessionId);
    expect(await wake(followUp)).toBe("thread_left");
    expect(await left(followUp.id)).toEqual(closedAs("thread_left"));
  });

  test("a session that had left the thread before it was set is not what was talked of there: it wakes", async () => {
    const sessionId = await followUpSession(db, world, THREAD_TS, 60 * MINUTE);
    const followUp = await due({ threadTs: THREAD_TS });
    await narrowed(sessionId);
    await client.query(
      `UPDATE session_links SET revoked_at =
         (SELECT created_at - interval '1 minute' FROM conversation_follow_ups
           WHERE id = $2)
       WHERE session_id = $1`,
      [sessionId, followUp.id],
    );
    expect(await wake(followUp)).toBe("issued");
  });

  const LONG_AGO = 30 * 24 * 60 * MINUTE;
  /** Hidden by itself, which leaves the thread it was the work of shown. */
  const hiddenByAdmin = async (sessionId: string, agoMs = 0) => {
    const id = randomUUID();
    await insertHiddenConversation(db, {
      id,
      workspaceId: world.workspaceId,
      sessionId,
      topicId: null,
      thread: null,
      reason: "asked",
      userId: null,
      saw: true,
      at: new Date(Date.now() - agoMs),
    });
    await putAway(db, {
      cause: "person_hid",
      hiddenId: id,
      sessions: [{ sessionId, relation: "own" }],
    });
  };
  const cleanedUpAgo = (sessionId: string, state = "deleted") =>
    client.query(
      `INSERT INTO session_cleanups (session_id, state, notice_id, period_days,
         last_used_at, notified_at, slack_notice, notice_settled_at,
         delete_after, deleted_at, purge_after, purge_claimed_at, purged_at)
       VALUES ($1, $2, gen_random_uuid(), 90, now() - interval '130 days',
         now() - interval '38 days', 'sent', now() - interval '38 days',
         now() - interval '31 days', now() - interval '30 days',
         now() - interval '23 days', now() - interval '23 days',
         CASE WHEN $2 = 'purged' THEN now() - interval '23 days' END)`,
      [sessionId, state],
    );
  const detachedAgo = (sessionId: string) =>
    client.query(
      "UPDATE session_links SET revoked_at = now() - interval '35 days' WHERE session_id = $1",
      [sessionId],
    );

  test.each<[string, (sessionId: string) => Promise<unknown>]>([
    ["deleted by the cleanup", (id) => cleanedUpAgo(id)],
    ["purged by the cleanup", (id) => cleanedUpAgo(id, "purged")],
    [
      "off its thread, then deleted by the cleanup",
      async (id) => {
        await detachedAgo(id);
        await cleanedUpAgo(id);
      },
    ],
    ["hidden by an owner", (id) => hiddenByAdmin(id, LONG_AGO)],
  ])(
    "a thread's session already %s when it was set does not close it",
    async (_what, change) => {
      const sessionId = await followUpSession(
        db,
        world,
        THREAD_TS,
        4 * LONG_AGO,
      );
      await change(sessionId);
      const followUp = await due({ threadTs: THREAD_TS });
      expect(await wake(followUp, { dryRun: true })).toBe("would_wake");
      // What had ended by then ends nothing by going on to its next end.
      await client.query(
        "UPDATE session_links SET revoked_at = coalesce(revoked_at, now()) WHERE session_id = $1",
        [sessionId],
      );
      expect(await wake(followUp)).toBe("issued");
    },
  );

  test("a session an owner hid since it was set closes it", async () => {
    const sessionId = await followUpSession(db, world, THREAD_TS, LONG_AGO);
    const followUp = await due({ threadTs: THREAD_TS });
    await hiddenByAdmin(sessionId);
    expect(await wake(followUp)).toBe("thread_left");
  });

  test("a conversation an owner hid is closed, and shown again it is not brought back", async () => {
    const followUp = await due({ threadTs: THREAD_TS });
    await insertHiddenConversation(db, {
      id: randomUUID(),
      workspaceId: world.workspaceId,
      sessionId: null,
      topicId: followUp.topicId,
      thread: {
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
        threadTs: THREAD_TS,
      },
      reason: "asked",
      userId: null,
      saw: true,
      at: new Date(),
    });
    expect(await wake(followUp)).toBe("thread_left");
    expect(await left(followUp.id)).toEqual(closedAs("thread_left"));
    await client.query("DELETE FROM hidden_conversations");
    expect(await wake(followUp)).toBe("gone");
  });

  describe("and the cleanup of unused sessions", () => {
    const keep = (sessionId: string) =>
      cleanupKeepOf(db, sessionId, slackSessionCloseParticipation);

    test("leaves the session of a thread still to be looked at again, and no other: not once it was woken, is held for a person, or its time is past the grace", async () => {
      const sessionId = await followUpSession(db, world, THREAD_TS);
      const elsewhere = await followUpSession(db, world, "1700000000.000900");
      expect(await keep(sessionId)).toBe("none");
      const followUp = await due({ threadTs: THREAD_TS, agoMs: -MINUTE });
      expect(await keep(sessionId)).toBe("open_wait");
      expect(await keep(elsewhere)).toBe("none");
      await followUpDueSince(db, followUp.id, 9 * MINUTE);
      expect(await keep(sessionId)).toBe("open_wait");
      await followUpDueSince(db, followUp.id, 11 * MINUTE);
      expect(await keep(sessionId)).toBe("none");

      const held = await due({ threadTs: THREAD_TS, agoMs: -MINUTE });
      expect(await keep(sessionId)).toBe("open_wait");
      await client.query(
        "UPDATE conversation_follow_ups SET state = 'held', end_reason = 'thread_quiet', held_at = now() WHERE id = $1",
        [held.id],
      );
      expect(await keep(sessionId)).toBe("none");
    });

    test("whichever comes first holds: a wake before it keeps the session until the turn has run, and one set before it and due after writes no turn", async () => {
      const kept = await followUpSession(db, world, THREAD_TS, 5 * MINUTE);
      const first = await due({ threadTs: THREAD_TS });
      expect(await wake(first)).toBe("issued");
      expect(await keep(kept)).toBe("open_wait");

      const other = "1700000000.000900";
      const hidden = await followUpSession(db, world, other, 5 * MINUTE);
      const second = await due({ threadTs: other });
      await cleanedUp(hidden);
      expect(await wake(second)).toBe("thread_left");
      expect(await left(first.id)).toMatchObject({
        state: "pending",
        turns: 1,
      });
    });
  });
});
