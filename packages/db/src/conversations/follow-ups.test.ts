import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CHANNEL_READ_WITHHELD_VALUES,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  type UserId,
} from "@werft-ai/contracts";
import {
  type ConversationViewer,
  type FollowUpArmInput,
  type FollowUpPageInput,
  type FollowUpsSeen,
  InvalidCursorError,
  placeSource,
  SecretKey,
  storedSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { closeSlackApp } from "../surface/slack-app-close.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  FOLLOW_UP_APP,
  FOLLOW_UP_ASKER,
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpAsker,
  followUpHeld,
  followUpPlace,
  followUpQueuedTry,
  followUpSession,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresConversationTurnQueue } from "./conversation-turn-queue.ts";
import {
  dropFollowUpsOfAgent,
  dropFollowUpsOfSource,
} from "./follow-up-wake.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";

describe("follow-ups", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let topicId: ConversationTopicId;
  const store = () => createPostgresFollowUpStore(db);

  async function armed(
    turnId: ConversationTurnId,
    overrides: Partial<Omit<FollowUpArmInput, "holder">> = {},
  ) {
    const result = await followUpArm(
      db,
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

  test.each([
    ["another channel", "C0ELSE", null, null],
    ...CHANNEL_READ_WITHHELD_VALUES.map(
      (why) => [`another channel, ${why} since`, "C0ELSE", why, null] as const,
    ),
    ["its own channel", FOLLOW_UP_CHANNEL, null, "look at CI"],
  ])(
    "a note is handed to a later turn as its draft is: its turn read %s",
    async (_, channel, refused, handed) => {
      const turnId = await followUpTurn(db, world, topicId);
      await client.query(
        `INSERT INTO conversation_turn_channel_reads
           (turn_id, team_id, channel_id, channel_name, method, posts, refused)
         VALUES ($1, $2, $3, 'read', 'history', 1, $4)`,
        [turnId, FOLLOW_UP_TEAM, channel, refused],
      );
      const { followUp } = await armed(turnId, { note: "look at CI" });
      await client.query(
        `UPDATE conversation_follow_ups
         SET created_at = now() - interval '2 hours',
           due_at = now() - interval '1 hour'`,
      );
      const due = await store().due(10);
      expect(due.map((one) => one.followUp)).toMatchObject([
        { id: followUp.id, armedTurnId: turnId, note: handed },
      ]);
      // The console's list says no more of it than the agent is told.
      const listed = await store().find(world.workspaceId, followUp.id);
      expect(listed).toMatchObject({ state: "pending", note: handed });
      const next = await armed(await followUpTurn(db, world, topicId));
      expect(next.replacedNote).toBe(handed);
      expect((await rows()).map((row) => row.state)).toEqual([
        "replaced",
        "pending",
      ]);
    },
  );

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
      target: { agentId: world.agentId, topicId, asker: followUpAsker() },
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
      target: { agentId: world.agentId, topicId, asker: followUpAsker() },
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

  test("another person neither moves nor takes back the thread's, open or held, and it stands as it was; the one who asked still does both", async () => {
    const another = {
      kind: "slack_user" as const,
      id: `U${randomUUID().slice(0, 8)}`,
    };
    const theirTurn = await followUpTurn(db, world, topicId);
    const thread = { agentId: world.agentId, topicId };
    const mine = await armed(await followUpTurn(db, world, topicId));
    for (const state of ["pending", "held"]) {
      if (state === "held") {
        await client.query(
          "UPDATE conversation_follow_ups SET state = 'held', held_at = now(), end_reason = 'thread_quiet' WHERE id = $1",
          [mine.followUp.id],
        );
      }
      expect(
        await followUpArm(
          db,
          followUpArmInput(world, theirTurn, {
            askedBy: another,
            note: "look at something else",
          }),
        ),
      ).toEqual({ outcome: "set_by_another" });
      expect(
        await store().cancelAtomic({
          workspaceId: world.workspaceId,
          target: {
            ...thread,
            asker: { askedBy: another, turnId: theirTurn },
          },
          by: { kind: "agent" },
        }),
      ).toBeNull();
      expect(await store().openIn(thread)).toBe(true);
      expect(await rows()).toMatchObject([
        { state, note: "check whether the pull request merged" },
      ]);
    }
    const next = await armed(await followUpTurn(db, world, topicId));
    expect(next.replacedNote).toBe("check whether the pull request merged");
    expect(
      await store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { ...thread, asker: followUpAsker() },
        by: { kind: "agent" },
      }),
    ).not.toBeNull();
    expect(await store().openIn(thread)).toBe(false);
  });

  test("one asked for before the person linked their Slack account is theirs after: they set another in its place", async () => {
    await armed(await followUpTurn(db, world, topicId));
    const turnId = await followUpTurn(db, world, topicId);
    const linked = { kind: "user" as const, id: randomUUID() };
    expect(
      await followUpArm(
        db,
        followUpArmInput(world, turnId, { askedBy: linked }),
      ),
    ).toEqual({ outcome: "set_by_another" });
    await client.query(
      "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
      [turnId, JSON.stringify({ slackUserId: FOLLOW_UP_ASKER })],
    );
    await armed(turnId, { askedBy: linked });
    expect((await rows()).map((row) => row.state)).toEqual([
      "replaced",
      "pending",
    ]);
  });

  test("another workspace's call neither sets from the turn nor cancels the follow-up", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    const elsewhere = randomUUID();
    expect(
      await followUpArm(
        db,
        followUpArmInput(world, turnId, { workspaceId: elsewhere }),
      ),
    ).toEqual({ outcome: "unknown_turn" });
    const { followUp } = await armed(turnId);
    for (const target of [
      { id: followUp.id },
      { agentId: world.agentId, topicId, asker: followUpAsker() },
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
    await armed(await followUpTurn(db, world, topicId));
    await removeAllRecords(db, world.conversationId);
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

  test("a second open follow-up in one thread is refused by the table", async () => {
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
    ).rejects.toThrow(/conversation_follow_ups_open_uniq/);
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
      ["state = 'held'", "shape"],
      ["held_at = now()", "shape"],
      ["state = 'held', end_reason = 'thread_quiet'", "shape"],
      [
        "state = 'cancelled', note = NULL, ended_at = now(), end_reason = 'cancelled_by_agent', held_at = now()",
        "shape",
      ],
      ["state = 'held', end_reason = 'server_down'", "shape"],
      ["state = 'held', end_reason = 'thread_quiet', note = NULL", "shape"],
      [
        "state = 'held', end_reason = 'waits_for_person', ended_at = now()",
        "shape",
      ],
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

  const audit = () => ({
    principal: { ownerId: world.workspaceId },
    receiptId: randomUUID(),
  });
  /** Someone in just these channels, of an agent they may use. */
  const inside = (...presentIn: string[]): ConversationViewer => ({
    userId: randomUUID(),
    agentIds: [world.agentId],
    presentIn,
  });
  const counts = (overrides: Partial<FollowUpsSeen> = {}) =>
    store().counts({
      workspaceId: world.workspaceId,
      agentIds: [world.agentId],
      viewer: inside(world.conversationId),
      ...overrides,
    });
  const openCount = async (
    viewer: ConversationViewer,
    { workspaceId, agentId } = world,
  ) => (await counts({ workspaceId, agentIds: [agentId], viewer })).open;
  const cancelReceipts = async () =>
    (
      await client.query<{
        operation: string;
        resource: unknown;
        result: unknown;
      }>(
        `SELECT operation, target_ref->'resource' AS resource, result
           FROM receipts WHERE operation = 'cancel_follow_up'`,
      )
    ).rows;

  describe("the console's reads and cancels", () => {
    const page = (overrides: Partial<FollowUpPageInput> = {}) =>
      store().page({
        workspaceId: world.workspaceId,
        agentIds: [world.agentId],
        viewer: inside(world.conversationId),
        state: null,
        cursor: undefined,
        limit: 50,
        ...overrides,
      });
    const ids = (listed: Awaited<ReturnType<typeof page>>) =>
      listed.map(({ row }) => row.id);

    /** Another agent of the same workspace, in the same channel. */
    async function otherAgentWorld(): Promise<FollowUpWorld> {
      const agentId = await fixtureAgent(db, {
        id: randomUUID(),
        workspaceId: world.workspaceId,
        managingTeamId: await fixtureTeam(db, world.workspaceId),
        slug: "other",
        name: "other",
        status: "active",
      });
      const conversation = await createPostgresConversationStore(
        db,
      ).findOrCreateConversation({
        kind: "channel",
        workspaceId: world.workspaceId,
        agentId,
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
      });
      return { ...world, agentId, conversationId: conversation.id };
    }

    test("the agent's follow-ups list newest first, pending or ended apart, a page at a time, no other agent's", async () => {
      const older = await armed(await followUpTurn(db, world, topicId));
      const other = await followUpThread(db, world, "1700000000.000300");
      const newer = await armed(await followUpTurn(db, world, other));
      // PGlite's clock is ms-grained: one minute apart, the order is sure.
      await client.query(
        "UPDATE conversation_follow_ups SET created_at = created_at - interval '1 minute' WHERE id = $1",
        [older.followUp.id],
      );
      await store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { id: older.followUp.id },
        by: { kind: "agent" },
      });
      const elsewhere = await otherAgentWorld();
      const theirs = await followUpArm(
        db,
        followUpArmInput(
          elsewhere,
          await followUpTurn(
            db,
            elsewhere,
            await followUpThread(db, elsewhere, "1700000000.000700"),
          ),
        ),
      );
      if (theirs.outcome !== "armed") throw new Error(theirs.outcome);

      expect(ids(await page())).toEqual([newer.followUp.id, older.followUp.id]);
      expect(ids(await page({ state: "pending" }))).toEqual([
        newer.followUp.id,
      ]);
      expect(ids(await page({ state: "ended" }))).toEqual([older.followUp.id]);

      const first = await page({ limit: 1 });
      expect(ids(first)).toEqual([newer.followUp.id]);
      const second = await page({ limit: 1, cursor: first[0]?.cursor });
      expect(ids(second)).toEqual([older.followUp.id]);
      expect(Number(first[0]?.at)).toBeGreaterThan(Number(second[0]?.at));
      expect(await page({ cursor: second[0]?.cursor })).toEqual([]);
      await expect(page({ cursor: "x" })).rejects.toBeInstanceOf(
        InvalidCursorError,
      );

      const both = inside(world.conversationId, elsewhere.conversationId);
      expect(await openCount(both)).toBe(1);
      expect(await openCount(both, elsewhere)).toBe(1);
      expect(await counts()).toEqual({ open: 1, ended: 1 });
    });

    test("a person's own are those they asked for, of every agent, and no one else's", async () => {
      const person = await newUser();
      const askedBy = { kind: "user" as const, id: person };
      const mine = await armed(await followUpTurn(db, world, topicId), {
        askedBy,
      });
      const other = await followUpThread(db, world, "1700000000.000300");
      await armed(await followUpTurn(db, world, other));
      const elsewhere = await otherAgentWorld();
      const thread = await followUpThread(db, elsewhere, "1700000000.000700");
      const theirs = await followUpArm(
        db,
        followUpArmInput(elsewhere, await followUpTurn(db, elsewhere, thread), {
          askedBy,
        }),
      );
      if (theirs.outcome !== "armed") throw new Error(theirs.outcome);
      const agentIds = [world.agentId, elsewhere.agentId];
      const viewer = {
        ...inside(world.conversationId, elsewhere.conversationId),
        agentIds,
      };
      const own = { agentIds, askedBy: person, viewer };
      expect(ids(await page(own)).sort()).toEqual(
        [mine.followUp.id, theirs.followUp.id].sort(),
      );
      expect(await counts(own)).toEqual({ open: 2, ended: 0 });
      expect(ids(await page({ ...own, agentIds: [world.agentId] }))).toEqual([
        mine.followUp.id,
      ]);
      expect(await page({ ...own, askedBy: randomUUID() })).toEqual([]);
      const { workspaceId } = world;
      const agentsOf = (workspace: string, who: string) =>
        store().agentIdsAskedBy(workspace, who);
      expect((await agentsOf(workspaceId, person)).sort()).toEqual(
        agentIds.sort(),
      );
      expect(await agentsOf(workspaceId, randomUUID())).toEqual([]);
      expect(await agentsOf(randomUUID(), person)).toEqual([]);
    });

    test("a session's are those of the thread it is the newest session of", async () => {
      await followUpPlace(db, world);
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const other = await followUpThread(db, world, "1700000000.000300");
      await armed(await followUpTurn(db, world, other));
      const link = (ageMinutes: number) =>
        followUpSession(db, world, "1700000000.000100", ageMinutes * 60_000);
      const earlier = await link(10);
      const newest = await link(5);
      const listed = await page({ sessionId: newest });
      expect(listed.map(({ row }) => [row.id, row.sessionId])).toEqual([
        [followUp.id, newest],
      ]);
      expect((await counts({ sessionId: newest })).open).toBe(1);
      expect(await page({ sessionId: earlier })).toEqual([]);
    });

    test("a list holds and counts the follow-ups of the conversations the viewer may see alone, its page none the shorter", async () => {
      const mine = await armed(await followUpTurn(db, world, topicId));
      const secondChannel = "C0SECOND";
      const conversations = createPostgresConversationStore(db);
      const second = await conversations.findOrCreateConversation({
        kind: "channel",
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        teamId: FOLLOW_UP_TEAM,
        channelId: secondChannel,
      });
      const secondTopic = await conversations.findOrCreateThreadTopic(
        second.id,
        {
          teamId: FOLLOW_UP_TEAM,
          channelId: secondChannel,
          threadTs: "1700000000.000500",
        },
      );
      const theirs = await armed(
        await followUpTurn(
          db,
          { ...world, conversationId: second.id },
          secondTopic.id,
        ),
      );

      // PGlite's clock is ms-grained: two rows may tie, so compare unordered.
      const both = inside(world.conversationId, second.id);
      expect(ids(await page({ viewer: both })).sort()).toEqual(
        [mine.followUp.id, theirs.followUp.id].sort(),
      );
      expect(await openCount(both)).toBe(2);
      for (const [id, shown] of [
        [world.conversationId, [mine.followUp.id]],
        [second.id, [theirs.followUp.id]],
        [randomUUID(), []],
      ] as const) {
        const viewer = inside(id);
        const one = await page({ viewer, limit: 1 });
        expect(ids(one)).toEqual([...shown]);
        expect(await openCount(viewer)).toBe(shown.length);
      }
    });

    test("another workspace's call neither finds, lists nor cancels the follow-up", async () => {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const elsewhere = randomUUID();
      expect(await store().find(elsewhere, followUp.id)).toBeNull();
      expect(ids(await page({ workspaceId: elsewhere }))).toEqual([]);
      expect(
        await openCount(inside(world.conversationId), {
          ...world,
          workspaceId: elsewhere,
        }),
      ).toBe(0);
      expect(
        await store().cancelAudited(
          { workspaceId: elsewhere, id: followUp.id, userId: null },
          audit(),
        ),
      ).toBeNull();
      expect((await rows()).map((row) => row.state)).toEqual(["pending"]);
      expect(await cancelReceipts()).toEqual([]);
    });

    test("a cancel from the console ends it once with one receipt on the agent; again it answers the row as it is", async () => {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const person = await newUser();
      const cancel = () =>
        store().cancelAudited(
          { workspaceId: world.workspaceId, id: followUp.id, userId: person },
          audit(),
        );
      const first = await cancel();
      expect(first?.receiptId).toEqual(expect.any(String));
      expect(first?.followUp).toMatchObject({
        id: followUp.id,
        state: "cancelled",
        endReason: "cancelled_by_person",
        endedByUserId: person,
        note: null,
      });
      const endedAt = first?.followUp.endedAt;
      const again = await cancel();
      expect(again?.receiptId).toBeNull();
      expect(again?.followUp.state).toBe("cancelled");
      expect(again?.followUp.endedAt).toBe(endedAt);
      expect(await cancelReceipts()).toEqual([
        {
          operation: "cancel_follow_up",
          resource: { kind: "agent", id: world.agentId },
          result: {
            follow_up_id: followUp.id,
            conversation_id: world.conversationId,
            state_before: "pending",
            state_after: "cancelled",
          },
        },
      ]);
    });

    test("a cancel from the console of one whose woken turn already started ends it cancelled at once, its woken turn kept, with one receipt", async () => {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const woken = await followUpTurn(db, world, topicId);
      // The waking pass names the turn it woke while the follow-up stays pending.
      await client.query(
        "UPDATE conversation_follow_ups SET woken_turn_id = $2 WHERE id = $1",
        [followUp.id, woken],
      );
      // A runtime holds it.
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId: woken,
        topicId,
        agentId: world.agentId,
        state: "leased",
      });
      const result = await store().cancelAudited(
        { workspaceId: world.workspaceId, id: followUp.id, userId: null },
        audit(),
      );
      expect(result?.receiptId).toEqual(expect.any(String));
      expect(result?.followUp).toMatchObject({
        state: "cancelled",
        endReason: "cancelled_by_person",
        wokenTurnId: woken,
        note: null,
      });
      expect((await cancelReceipts()).length).toBe(1);
      // That turn runs on to its end.
      const turn = await client.query(
        `SELECT t.state, q.state AS queue_state FROM conversation_turns t
         JOIN conversation_turn_queue q ON q.turn_id = t.id WHERE t.id = $1`,
        [woken],
      );
      expect(turn.rows).toEqual([{ state: "running", queue_state: "leased" }]);
    });

    test("a cancel of one ended otherwise writes no receipt and leaves it as it ended", async () => {
      const first = await armed(await followUpTurn(db, world, topicId));
      await armed(await followUpTurn(db, world, topicId));
      const result = await store().cancelAudited(
        { workspaceId: world.workspaceId, id: first.followUp.id, userId: null },
        audit(),
      );
      expect(result?.receiptId).toBeNull();
      expect(result?.followUp.state).toBe("replaced");
      expect(await cancelReceipts()).toEqual([]);
    });

    test("a follow-up is its channel's people's until a binding calls the channel public, and names its thread", async () => {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      const viewer = inside();
      expect(ids(await page({ viewer }))).toEqual([]);
      expect(await openCount(viewer)).toBe(0);
      const installationId = randomUUID();
      await client.query(
        "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0FOLLOW', $3)",
        [installationId, world.workspaceId, FOLLOW_UP_TEAM],
      );
      await client.query(
        `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode, listen,
          ceiling_actions, ceiling_disclosure, status)
         VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
          '{}', 'full', 'ready')`,
        [
          randomUUID(),
          world.workspaceId,
          world.agentId,
          installationId,
          FOLLOW_UP_CHANNEL,
        ],
      );
      expect(await store().find(world.workspaceId, followUp.id)).toMatchObject({
        thread: {
          teamId: FOLLOW_UP_TEAM,
          channelId: FOLLOW_UP_CHANNEL,
          ts: "1700000000.000100",
        },
      });
      expect(ids(await page({ viewer }))).toEqual([followUp.id]);
      expect(await openCount(viewer)).toBe(1);
      expect(await openCount({ ...viewer, agentIds: [] })).toBe(0);
    });

    test("a cancelled follow-up leaves its thread free: the next set there replaces nothing", async () => {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      await store().cancelAudited(
        { workspaceId: world.workspaceId, id: followUp.id, userId: null },
        audit(),
      );
      const next = await armed(await followUpTurn(db, world, topicId));
      expect(next.replacedNote).toBeNull();
      expect((await rows()).map((row) => row.state)).toEqual([
        "cancelled",
        "pending",
      ]);
    });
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
      expect(await followUpArm(db, followUpArmInput(world, turnId))).toEqual({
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
          target: { agentId: world.agentId, topicId, asker: followUpAsker() },
          by: { kind: "agent" },
        }),
      ).toMatchObject({
        followUp: { state: "cancelled", endReason: "cancelled_by_agent" },
        turn: "already_started",
      });
      expect(
        (await followUpArm(db, followUpArmInput(world, turnId))).outcome,
      ).toBe("armed");
    });

    test("a cancel from the console of one whose turn waits there: that try is ended and never handed out, with one receipt, and a second cancel adds none", async () => {
      const { followUp, turnId } = await wokenTry();
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId,
        topicId,
        agentId: world.agentId,
      });
      const person = await newUser();
      const cancel = () =>
        store().cancelAudited(
          { workspaceId: world.workspaceId, id: followUp.id, userId: person },
          audit(),
        );
      const first = await cancel();
      expect(first?.receiptId).toEqual(expect.any(String));
      expect(first?.followUp).toMatchObject({
        id: followUp.id,
        state: "cancelled",
        endReason: "cancelled_by_person",
        endedByUserId: person,
        note: null,
        wokenTurnId: turnId,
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
      expect((await cancel())?.receiptId).toBeNull();
      expect(await cancelReceipts()).toEqual([
        {
          operation: "cancel_follow_up",
          resource: { kind: "agent", id: world.agentId },
          result: {
            follow_up_id: followUp.id,
            conversation_id: world.conversationId,
            state_before: "pending",
            state_after: "cancelled",
          },
        },
      ]);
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

  test("a deleted post drops the follow-ups of its own workspace and team alone, where channel and ts are the same", async () => {
    const { followUp } = await armed(await followUpTurn(db, world, topicId));
    const mark = {
      workspaceId: world.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
      ts: followUp.sourceTs,
    };
    await dropFollowUpsOfSource(db, { ...mark, workspaceId: randomUUID() });
    await dropFollowUpsOfSource(db, { ...mark, teamId: "T0OTHER" });
    expect((await rows()).map((row) => row.state)).toEqual(["pending"]);
    await dropFollowUpsOfSource(db, mark);
    expect((await rows()).map((row) => row.state)).toEqual(["dropped"]);
  });

  describe("a set checked again as it writes", () => {
    const noted = async () => (await rows()).filter((row) => row.note !== null);
    const set = (turnId: ConversationTurnId) =>
      followUpArm(db, followUpArmInput(world, turnId));

    test("after the post it rests on, or one its turn read, was deleted: source_deleted", async () => {
      const resting = await followUpTurn(db, world, topicId);
      const read = await followUpTurn(db, world, topicId);
      await client.query(
        `UPDATE conversation_turns SET sources = $2::jsonb WHERE id = $1`,
        [
          read,
          JSON.stringify(
            storedSourceSet({
              direct: [
                placeSource({
                  teamId: FOLLOW_UP_TEAM,
                  channelId: FOLLOW_UP_CHANNEL,
                  ts: "1700000000.000900",
                }),
              ],
              inherited: [],
              overflow: false,
            }),
          ),
        ],
      );
      const marks = createPostgresSlackSourceMarkStore(db);
      for (const ts of ["1700000000.000200", "1700000000.000900"]) {
        await marks.markDeleted({
          workspaceId: world.workspaceId,
          teamId: FOLLOW_UP_TEAM,
          channelId: FOLLOW_UP_CHANNEL,
          ts,
          at: new Date(),
        });
      }
      expect(await set(resting)).toEqual({ outcome: "source_deleted" });
      expect(
        await followUpArm(
          db,
          followUpArmInput(world, read, { sourceTs: "1700000000.000300" }),
        ),
      ).toEqual({ outcome: "source_deleted" });
      expect(await noted()).toEqual([]);
    });

    test("by a turn stopped since its admission: not_holder, and the one open there stays", async () => {
      const first = await armed(await followUpTurn(db, world, topicId));
      const stopped = await followUpTurn(db, world, topicId);
      await client.query(
        "UPDATE conversation_turns SET state = 'no_decision', ended_at = now(), end_reason = 'emergency_stopped' WHERE id = $1",
        [stopped],
      );
      expect(await set(stopped)).toEqual({ outcome: "not_holder" });
      expect((await noted()).map((row) => row.id)).toEqual([first.followUp.id]);
    });

    test("under a lease that ended, another lease's, another runtime's, or past the permit: not_holder", async () => {
      const turnId = await followUpTurn(db, world, topicId);
      const held = await followUpHeld(db, turnId);
      const ask = (holder = held.holder) =>
        store().armAtomic({ ...followUpArmInput(world, turnId), holder });
      const other = randomUUID();
      expect(
        await ask({
          ...held.holder,
          leaseId: other as typeof held.holder.leaseId,
        }),
      ).toEqual({ outcome: "not_holder" });
      expect(
        await ask({
          ...held.holder,
          runtimeId: conversationRuntimeIdSchema.parse(other),
        }),
      ).toEqual({ outcome: "not_holder" });
      // Another runtime token than the lease was taken under.
      expect(
        await ask({
          ...held.holder,
          token: { id: other, seat: "seat-a", origin: "enrolled" },
        }),
      ).toEqual({ outcome: "not_holder" });
      for (const [table, column] of [
        ["conversation_turn_queue", "lease_expires_at"],
        ["conversation_turn_permits", "expires_at"],
      ]) {
        const over = (when: string) =>
          client.query(
            `UPDATE ${table} SET ${column} = now() + interval '${when}' WHERE turn_id = $1`,
            [turnId],
          );
        await over("-1 second");
        expect(await ask()).toEqual({ outcome: "not_holder" });
        await over("3 minutes");
      }
      expect(await noted()).toEqual([]);
      expect((await ask()).outcome).toBe("armed");
    });

    test("after the agent's Slack app closed, with its turn still running: unbound", async () => {
      await followUpPlace(db, world);
      const turnId = await followUpTurn(db, world, topicId);
      await db.transaction((tx) =>
        closeSlackApp(tx, {
          workspaceId: world.workspaceId,
          slackAppId: randomUUID(),
          appId: FOLLOW_UP_APP,
          agentId: world.agentId,
          closedBy: null,
        }),
      );
      expect(await set(turnId)).toEqual({ outcome: "unbound" });
      expect(await noted()).toEqual([]);
    });
  });

  test("a time too far to be a date is refused as bad_time and writes no row", async () => {
    const turnId = await followUpTurn(db, world, topicId);
    for (const afterMinutes of [Number.POSITIVE_INFINITY, 1e15]) {
      expect(
        await followUpArm(
          db,
          followUpArmInput(world, turnId, { afterMinutes }),
        ),
      ).toEqual({ outcome: "bad_time" });
    }
    const count = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM conversation_follow_ups",
    );
    expect(count.rows).toEqual([{ n: 0 }]);
  });

  describe("a follow-up held for a person", () => {
    async function seedHeld(id: string, reason: string) {
      await client.query(
        "UPDATE conversation_follow_ups SET state = 'held', end_reason = $2, held_at = now() WHERE id = $1",
        [id, reason],
      );
    }

    async function held(reason: "waits_for_person" | "thread_quiet") {
      const { followUp } = await armed(await followUpTurn(db, world, topicId));
      await seedHeld(followUp.id, reason);
      const record = await store().find(world.workspaceId, followUp.id);
      if (record === null) throw new Error("not held");
      return record;
    }

    const heldAts = async () =>
      (
        await client.query<{ held_at: string | null }>(
          "SELECT held_at::text AS held_at FROM conversation_follow_ups ORDER BY created_at, state",
        )
      ).rows.map((row) => row.held_at);

    test("a set in the thread, a cancel by the agent or a person, and a drop each clear the time", async () => {
      const first = await held("thread_quiet");
      await armed(await followUpTurn(db, world, topicId), { note: "next" });
      expect(await heldAts()).toEqual([null, null]);
      expect(await rows()).toMatchObject([
        { id: first.id, state: "replaced" },
        { state: "pending" },
      ]);

      const second = await held("waits_for_person");
      expect(second.heldAt).not.toBeNull();
      const byAgent = await store().cancelAtomic({
        workspaceId: world.workspaceId,
        target: { id: second.id },
        by: { kind: "agent" },
      });
      expect(byAgent?.followUp).toMatchObject({
        state: "cancelled",
        heldAt: null,
      });

      const third = await held("thread_quiet");
      expect(third.heldAt).not.toBeNull();
      const byPerson = await store().cancelAudited(
        {
          workspaceId: world.workspaceId,
          id: third.id,
          userId: await newUser(),
        },
        audit(),
      );
      expect(byPerson?.followUp).toMatchObject({
        state: "cancelled",
        heldAt: null,
      });

      const fourth = await held("waits_for_person");
      expect(fourth.heldAt).not.toBeNull();
      await dropFollowUpsOfAgent(db, {
        workspaceId: world.workspaceId,
        agentId: world.agentId,
      });
      expect(await heldAts()).toEqual([null, null, null, null, null]);
      const dropped = await store().find(world.workspaceId, fourth.id);
      expect(dropped).toMatchObject({ state: "dropped", heldAt: null });
    });

    test("a held one keeps its thread's one open place: the table refuses a pending one beside it", async () => {
      const record = await held("waits_for_person");
      await expect(
        client.query(
          `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
             conversation_id, topic_id, armed_turn_id, asked_by_kind,
             asked_by_id, source_ts, due_at, note, state)
           SELECT $1, workspace_id, agent_id, conversation_id, topic_id,
             armed_turn_id, 'slack_user', 'U0ASKER', '1700000000.000200',
             now() + interval '1 hour', 'again', 'pending'
           FROM conversation_follow_ups WHERE id = $2`,
          [randomUUID(), record.id],
        ),
      ).rejects.toThrow(/conversation_follow_ups_open_uniq/);
    });

    test("a set in its thread replaces it and hands back its note: the new one alone is open", async () => {
      const record = await held("thread_quiet");
      const next = await armed(await followUpTurn(db, world, topicId), {
        note: "look again",
      });
      expect(next.replacedNote).toBe("check whether the pull request merged");
      expect(await rows()).toMatchObject([
        { id: record.id, state: "replaced", note: null, end_reason: null },
        { id: next.followUp.id, state: "pending", note: "look again" },
      ]);
    });

    test("the agent's take-back in its thread ends it", async () => {
      const record = await held("waits_for_person");
      expect(
        await store().cancelAtomic({
          workspaceId: world.workspaceId,
          target: { agentId: world.agentId, topicId, asker: followUpAsker() },
          by: { kind: "agent" },
        }),
      ).toMatchObject({
        followUp: { id: record.id, state: "cancelled", note: null },
        turn: "none",
      });
    });

    test("a cancel from the console ends it with a receipt that says it was held", async () => {
      const record = await held("thread_quiet");
      const person = await newUser();
      const cancelled = await store().cancelAudited(
        { workspaceId: world.workspaceId, id: record.id, userId: person },
        audit(),
      );
      expect(cancelled?.followUp).toMatchObject({
        state: "cancelled",
        endReason: "cancelled_by_person",
        endedByUserId: person,
        note: null,
      });
      expect(cancelled?.receiptId).toEqual(expect.any(String));
      expect(await cancelReceipts()).toMatchObject([
        { result: { state_before: "held", state_after: "cancelled" } },
      ]);
    });

    test("the open list and its count hold it with the pending; the ended list does not", async () => {
      const record = await held("thread_quiet");
      const list = (state: "pending" | "ended") =>
        store().page({
          workspaceId: world.workspaceId,
          agentIds: [world.agentId],
          viewer: inside(world.conversationId),
          state,
          cursor: undefined,
          limit: 50,
        });
      expect((await list("pending")).map(({ row }) => row.id)).toEqual([
        record.id,
      ]);
      expect(await list("ended")).toEqual([]);
      expect(await openCount(inside(world.conversationId))).toBe(1);
    });

    test("a deleted post it rests on and its agent's closed app drop it, its note gone", async () => {
      const onPost = await held("thread_quiet");
      await dropFollowUpsOfSource(db, {
        workspaceId: world.workspaceId,
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
        ts: onPost.sourceTs,
      });
      const other = await followUpThread(db, world, "1700000000.000900");
      const { followUp } = await armed(await followUpTurn(db, world, other));
      await seedHeld(followUp.id, "waits_for_person");
      expect(
        await dropFollowUpsOfAgent(db, {
          workspaceId: world.workspaceId,
          agentId: world.agentId,
        }),
      ).toBe(1);
      expect(await rows()).toMatchObject([
        {
          id: onPost.id,
          state: "dropped",
          end_reason: "source_deleted",
          note: null,
        },
        {
          id: followUp.id,
          state: "dropped",
          end_reason: "channel_unreachable",
          note: null,
        },
      ]);
    });
  });

  describe("what a turn that sets one is", () => {
    const mentionTs = "1700000000.000300";

    async function mentioned(
      turnId: ConversationTurnId,
      kind: string | null,
    ): Promise<void> {
      await client.query(
        `INSERT INTO conversation_engagements (workspace_id, agent_id,
           team_id, channel_id, ts, kind, conversation_turn_id)
         VALUES ($1, $2, $3, $4, $5, 'mention', $6)`,
        [
          world.workspaceId,
          world.agentId,
          FOLLOW_UP_TEAM,
          FOLLOW_UP_CHANNEL,
          mentionTs,
          turnId,
        ],
      );
      await client.query(
        "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
        [
          turnId,
          JSON.stringify({
            subject: {
              principal: null,
              surface:
                kind === null
                  ? { kind: "slack" }
                  : { kind: "slack", slack_user_kind: kind },
            },
            slackUserId: "U0ASKER",
          }),
        ],
      );
    }

    test("a person's mention: none woke it, it rests on the mention, its author as the call was judged", async () => {
      const turnId = await followUpTurn(db, world, topicId);
      await mentioned(turnId, "guest");
      expect(
        await store().armingOf({ workspaceId: world.workspaceId, turnId }),
      ).toEqual({ wokenFor: null, sourceTs: mentionTs, authorKind: "guest" });
    });

    test("an author kind not kept, or a word not known, is none; a turn with no mention rests on nothing", async () => {
      const unkept = await followUpTurn(db, world, topicId);
      await mentioned(unkept, null);
      expect(
        (
          await store().armingOf({
            workspaceId: world.workspaceId,
            turnId: unkept,
          })
        )?.authorKind,
      ).toBeNull();
      const bare = await followUpTurn(db, world, topicId);
      await client.query(
        `UPDATE conversation_turns SET slack_subject = '{"subject":{"surface":{"slack_user_kind":"owner"}}}'::jsonb WHERE id = $1`,
        [bare],
      );
      expect(
        await store().armingOf({
          workspaceId: world.workspaceId,
          turnId: bare,
        }),
      ).toEqual({ wokenFor: null, sourceTs: null, authorKind: null });
    });

    test("a post the turn only replied under or took up unasked is no mention to rest on", async () => {
      const turnId = await followUpTurn(db, world, topicId);
      for (const [ts, kind] of [
        ["1700000000.000310", "reply"],
        ["1700000000.000320", "proactive"],
      ]) {
        await client.query(
          `INSERT INTO conversation_engagements (workspace_id, agent_id,
             team_id, channel_id, ts, kind, conversation_turn_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            world.workspaceId,
            world.agentId,
            FOLLOW_UP_TEAM,
            FOLLOW_UP_CHANNEL,
            ts,
            kind,
            turnId,
          ],
        );
      }
      expect(
        (
          await store().armingOf({
            workspaceId: world.workspaceId,
            turnId,
          })
        )?.sourceTs,
      ).toBeNull();
    });

    test("a turn a follow-up woke, by its try in the line or its row: for who asked first, on the post it rested on", async () => {
      const arming = await followUpTurn(db, world, topicId);
      const first = await armed(arming, {
        askedBy: { kind: "user", id: "user-1" },
        sourceTs: "1700000000.000250",
      });
      const queuedTurn = await followUpTurn(db, world, topicId);
      await followUpQueuedTry(db, {
        followUpId: first.followUp.id,
        turnId: queuedTurn,
        topicId,
        agentId: world.agentId,
      });
      const woken = {
        wokenFor: { kind: "user" as const, id: "user-1" },
        sourceTs: "1700000000.000250",
        authorKind: null,
      };
      expect(
        await store().armingOf({
          workspaceId: world.workspaceId,
          turnId: queuedTurn,
        }),
      ).toEqual(woken);
      const rowTurn = await followUpTurn(db, world, topicId);
      await client.query(
        "UPDATE conversation_follow_ups SET woken_turn_id = $2 WHERE id = $1",
        [first.followUp.id, rowTurn],
      );
      expect(
        await store().armingOf({
          workspaceId: world.workspaceId,
          turnId: rowTurn,
        }),
      ).toEqual(woken);
    });

    test("another workspace's turn, or none: null", async () => {
      const turnId = await followUpTurn(db, world, topicId);
      expect(
        await store().armingOf({ workspaceId: randomUUID(), turnId }),
      ).toBeNull();
      expect(
        await store().armingOf({
          workspaceId: world.workspaceId,
          turnId: randomUUID() as ConversationTurnId,
        }),
      ).toBeNull();
    });
  });
});
