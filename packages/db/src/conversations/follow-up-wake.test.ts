import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTopicId,
  type ConversationTurnId,
  conversationCallKeySchema,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  FOLLOW_UP_THREAD_QUIET_MS,
  type FollowUpDropReason,
  type FollowUpRecord,
  type FollowUpTryRead,
  type FollowUpTurnWrite,
  type FollowUpWake,
  type FollowUpWakeInput,
  hashConversationCallToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  createPostgresLateFollowUps,
  createPostgresToldFollowUps,
  followUpCancelledKey,
  followUpDownKey,
  followUpHeldKey,
} from "../surface/follow-up-notices.ts";
import { closeSlackApp } from "../surface/slack-app-close.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  FOLLOW_UP_ASKER,
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpAsker,
  followUpDueSince,
  followUpHeld,
  followUpPlace,
  followUpPost,
  followUpQueuedTry,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import {
  allowGuests,
  linkSlackAccount,
  withGuestUseOpen,
} from "../testing/linked-slack.ts";
import { idOf, person } from "../testing/people.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { answerChannelsRead } from "./answer-channels.ts";
import {
  endUnstartedAgentTurns,
  stopChannelConversationTurns,
} from "./channel-turn-stops.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { dropFollowUpsOfAgent } from "./follow-up-wake.ts";
import { createPostgresFollowUpStore } from "./follow-ups.ts";
import { createPostgresMentionTurnStatuses } from "./mention-turn-statuses.ts";

const THREAD_TS = "1700000000.000100";
const SOURCE_TS = "1700000000.000200";
const READ_TS = "1700000000.000150";
const MINUTE = 60_000;

describe("waking a due follow-up", () => {
  let client: PGlite;
  let db: Database;
  let world: FollowUpWorld;
  let topicId: ConversationTopicId;
  let place: { installationId: string; bindingId: string };
  const store = () => createPostgresFollowUpStore(db);

  const turnWrite = (): FollowUpTurnWrite => {
    const turnId = randomUUID() as ConversationTurnId;
    return {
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
    };
  };

  /** A follow-up its decided arming turn set, due a minute ago unless told. */
  async function due(
    options: {
      topic?: ConversationTopicId;
      arming?: "decided" | "running" | "no_decision" | "voided_by_delete";
      agoMs?: number;
      /** The post its arming turn read, when not `READ_TS`. */
      read?: string;
    } = {},
  ): Promise<FollowUpRecord> {
    const topic = options.topic ?? topicId;
    const turnId = await followUpTurn(db, world, topic);
    await client.query(
      "UPDATE conversation_turns SET sources = $2::jsonb WHERE id = $1",
      [
        turnId,
        JSON.stringify({
          direct: [
            {
              team_id: FOLLOW_UP_TEAM,
              channel_id: FOLLOW_UP_CHANNEL,
              ts: options.read ?? READ_TS,
            },
          ],
          inherited: [],
        }),
      ],
    );
    const armed = await followUpArm(db, followUpArmInput(world, turnId));
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    const arming = options.arming ?? "decided";
    if (arming !== "running") {
      await endedConversationTurn(db, {
        turnId,
        end:
          arming === "decided"
            ? {
                state: "decided",
                decision: "no_reply",
                reason: null,
                answer: null,
              }
            : { state: arming },
      });
    }
    await followUpDueSince(db, armed.followUp.id, options.agoMs ?? MINUTE);
    return armed.followUp;
  }

  const wake = (
    followUp: Pick<FollowUpRecord, "id">,
    overrides: Partial<FollowUpWakeInput> = {},
  ) =>
    createPostgresToldFollowUps(db).wakeAtomic({
      id: followUp.id,
      workspaceId: world.workspaceId,
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      late: false,
      dryRun: false,
      turn: turnWrite(),
      claimMs: MINUTE,
      ...overrides,
    });

  const rowOf = async (id: string) =>
    (
      await client.query<{
        state: string;
        end_reason: string | null;
        note: string | null;
        woken_turn_id: string | null;
        ended: boolean;
      }>(
        `SELECT state, end_reason, note, woken_turn_id,
           ended_at IS NOT NULL AS ended
         FROM conversation_follow_ups WHERE id = $1`,
        [id],
      )
    ).rows[0];

  const ownTurns = async () =>
    (
      await client.query<{
        id: string;
        origin: string;
        state: string;
        requester_id: string;
        slack_installation_id: string | null;
        sources: { direct: { ts: string }[] } | null;
      }>(
        `SELECT id, origin, state, requester_id, slack_installation_id, sources
         FROM conversation_turns WHERE requester_kind = 'agent'
         ORDER BY created_at, id`,
      )
    ).rows;

  const dropped = (reason: FollowUpDropReason): FollowUpWake => ({
    outcome: "dropped",
    reason,
    line: null,
  });
  const droppedRow = (reason: string) => ({
    state: "dropped",
    end_reason: reason,
    note: null,
    woken_turn_id: null,
    ended: true,
  });

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await followUpWorld(db);
    topicId = await followUpThread(db, world, THREAD_TS);
    place = await followUpPlace(db, world);
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  test("an agent that does not speak first is still woken, its turn told the channel hears mentions", async () => {
    await client.query(
      "UPDATE surface_bindings SET listen = 'free' WHERE id = $1",
      [place.bindingId],
    );
    await client.query(
      "UPDATE agents SET proactive_enabled = false WHERE id = $1",
      [world.agentId],
    );
    const turn = turnWrite();
    expect(await wake(await due(), { turn })).toMatchObject({
      outcome: "issued",
      turnId: turn.turnId,
      listen: "mention",
    });
    expect((await ownTurns()).map((row) => row.id)).toEqual([turn.turnId]);
  });

  test("a due follow-up writes one running turn of the agent's own: m2, root none, through the channel's install, holding what its arming turn read and the post it answered; the follow-up stays pending, naming it", async () => {
    const followUp = await due();
    const turn = turnWrite();
    const woke = await wake(followUp, { turn });
    expect(woke).toMatchObject({
      outcome: "issued",
      turnId: turn.turnId,
      place: "channel",
    });
    const turns = await ownTurns();
    expect(turns).toEqual([
      {
        id: turn.turnId,
        origin: "m2",
        state: "running",
        requester_id: world.agentId,
        slack_installation_id: place.installationId,
        sources: expect.anything(),
      },
    ]);
    expect(turns[0]?.sources?.direct.map((key) => key.ts)).toEqual([
      READ_TS,
      SOURCE_TS,
    ]);
    const permit = await client.query(
      "SELECT root_kind, requester_user_id, call_key FROM conversation_turn_permits WHERE turn_id = $1",
      [turn.turnId],
    );
    expect(permit.rows).toEqual([
      { root_kind: "none", requester_user_id: null, call_key: turn.callKey },
    ]);
    expect(await rowOf(followUp.id)).toEqual({
      state: "pending",
      end_reason: null,
      note: "check whether the pull request merged",
      woken_turn_id: turn.turnId,
      ended: false,
    });
  });

  test("what a search found for the arming turn stands behind the turn it wakes, and behind the one that wakes next", async () => {
    const armed = async (followUp: FollowUpRecord) => {
      const { rows } = await client.query<{ id: ConversationTurnId }>(
        "SELECT armed_turn_id AS id FROM conversation_follow_ups WHERE id = $1",
        [followUp.id],
      );
      if (rows[0] === undefined) throw new Error("no follow-up");
      return rows[0].id;
    };
    const found = {
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    const foundOf = async (turnId: ConversationTurnId) =>
      (await answerChannelsRead(db, [turnId])).get(turnId);

    const first = await due();
    await client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, posts, read_at)
       VALUES ($1, $2, 'C0PRODUCT', 'product', 'search', 3, $3)`,
      [await armed(first), FOLLOW_UP_TEAM, found.found_at],
    );
    const woken = turnWrite();
    expect(await wake(first, { turn: woken })).toMatchObject({
      outcome: "issued",
    });
    expect(await foundOf(woken.turnId)).toEqual(found);

    // One the woken turn armed: that turn searched nothing itself.
    const next = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
    });
    await client.query(
      `UPDATE conversation_turns SET found_by_search = t.found_by_search
       FROM conversation_turns t
       WHERE conversation_turns.id = $1 AND t.id = $2`,
      [await armed(next), woken.turnId],
    );
    const again = turnWrite();
    expect(await wake(next, { turn: again })).toMatchObject({
      outcome: "issued",
    });
    expect(await foundOf(again.turnId)).toEqual(found);
  });

  test("[보안] a turn woken by a follow-up has heard of work one not known called for where the turn that armed it had", async () => {
    const heardOf = async (marked: boolean, ts: string) => {
      const followUp = await due({
        topic: await followUpThread(db, world, ts),
      });
      if (marked) {
        await client.query(
          `UPDATE conversation_turns SET caller_unknown = true
           WHERE id = (SELECT armed_turn_id FROM conversation_follow_ups
             WHERE id = $1)`,
          [followUp.id],
        );
      }
      const turn = turnWrite();
      expect(await wake(followUp, { turn })).toMatchObject({
        outcome: "issued",
      });
      const { rows } = await client.query<{ caller_unknown: boolean | null }>(
        "SELECT caller_unknown FROM conversation_turns WHERE id = $1",
        [turn.turnId],
      );
      return rows[0]?.caller_unknown;
    };
    expect(await heardOf(true, "1700000000.000901")).toBe(true);
    expect(await heardOf(false, "1700000000.000902")).toBeNull();
  });

  test("a turn woken by one that only followed a search says the conversation had searched", async () => {
    const followUp = await due();
    const {
      rows: [earlier],
    } = await client.query<{ id: string }>(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id,
         conversation_id, topic_id, origin, state, requester_kind, requester_id,
         decision, decision_reason, answer_text, ended_at, created_at)
       SELECT gen_random_uuid(), t.workspace_id, t.agent_id, t.conversation_id,
         t.topic_id, 'm2', 'decided', 'user', t.requester_id, 'reply', 'asked',
         'found it', now(), t.created_at - interval '1 minute'
       FROM conversation_turns t JOIN conversation_follow_ups f
         ON f.armed_turn_id = t.id WHERE f.id = $1 RETURNING id`,
      [followUp.id],
    );
    await client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, posts, read_at)
       VALUES ($1, $2, 'C0PRODUCT', 'product', 'search', 3, '2026-12-03T04:12:00Z')`,
      [earlier?.id, FOLLOW_UP_TEAM],
    );
    const turn = turnWrite();
    expect(await wake(followUp, { turn })).toMatchObject({ outcome: "issued" });
    expect(
      (await answerChannelsRead(db, [turn.turnId])).get(turn.turnId),
    ).toEqual({
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
      in_conversation: true,
    });
  });

  test("not due yet, or no longer pending, wakes nothing", async () => {
    const early = await due({ agoMs: -MINUTE });
    expect(await wake(early)).toEqual({ outcome: "gone" });
    const cancelled = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
    });
    await store().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { id: cancelled.id },
      by: { kind: "agent" },
    });
    expect(await wake(cancelled)).toEqual({ outcome: "gone" });
    expect(await ownTurns()).toEqual([]);
  });

  test("another workspace's call wakes nothing", async () => {
    const followUp = await due();
    expect(await wake(followUp, { workspaceId: randomUUID() })).toEqual({
      outcome: "gone",
    });
    expect(await ownTurns()).toEqual([]);
    expect((await rowOf(followUp.id))?.state).toBe("pending");
  });

  test("an arming turn still running is waited for while in time, and past it the follow-up is dropped: arming_turn_unfinished", async () => {
    const followUp = await due({ arming: "running" });
    expect(await wake(followUp)).toEqual({
      outcome: "wait",
      on: "arming_turn",
    });
    expect((await rowOf(followUp.id))?.state).toBe("pending");
    expect(await wake(followUp, { late: true, turn: null })).toEqual(
      dropped("arming_turn_unfinished"),
    );
    expect(await rowOf(followUp.id)).toEqual(
      droppedRow("arming_turn_unfinished"),
    );
    expect(await ownTurns()).toEqual([]);
  });

  test.each(["no_decision", "voided_by_delete"] as const)(
    "an arming turn that ended %s drops it: arming_turn_unfinished",
    async (arming) => {
      const followUp = await due({ arming });
      expect(await wake(followUp)).toEqual(dropped("arming_turn_unfinished"));
      expect(await rowOf(followUp.id)).toEqual(
        droppedRow("arming_turn_unfinished"),
      );
      expect(await ownTurns()).toEqual([]);
    },
  );

  test.each([
    ["the post its arming turn answered", SOURCE_TS],
    ["a post its arming turn read", READ_TS],
  ])("%s deleted drops it at its time: source_deleted", async (_what, ts) => {
    const followUp = await due();
    await client.query(
      `INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at)
       VALUES ($1, $2, $3, $4, now())`,
      [world.workspaceId, FOLLOW_UP_TEAM, FOLLOW_UP_CHANNEL, ts],
    );
    expect(await wake(followUp)).toEqual(dropped("source_deleted"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("source_deleted"));
    expect(await ownTurns()).toEqual([]);
  });

  test.each([
    ["paused", "UPDATE agents SET status = 'paused' WHERE id = $1"],
    ["archived", "UPDATE agents SET status = 'archived' WHERE id = $1"],
  ])("an agent %s drops it: agent_stopped", async (_what, change) => {
    const followUp = await due();
    await client.query(change, [world.agentId]);
    expect(await wake(followUp)).toEqual(dropped("agent_stopped"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("agent_stopped"));
    expect(await ownTurns()).toEqual([]);
  });

  test("an emergency stop of the agent's whole workspace drops it: agent_stopped", async () => {
    const followUp = await due();
    // The fixture may name a workspace it writes no row for.
    await client.query(
      `INSERT INTO workspaces (id, slug, name, settings)
       VALUES ($1, 'wake-stop', 'wake-stop', '{"kill_switch": true}')
       ON CONFLICT (id) DO UPDATE SET settings = excluded.settings`,
      [world.workspaceId],
    );
    expect(await wake(followUp)).toEqual(dropped("agent_stopped"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("agent_stopped"));
    expect(await ownTurns()).toEqual([]);
  });

  test("an emergency stop in the channel drops it: agent_stopped", async () => {
    const followUp = await due();
    await client.query(
      `UPDATE surface_bindings SET mode = 'off', emergency_stopped_at = now(),
         emergency_stop_reason = 'stop' WHERE id = $1`,
      [place.bindingId],
    );
    expect(await wake(followUp)).toEqual(dropped("agent_stopped"));
    expect(await ownTurns()).toEqual([]);
  });

  test("an emergency stop in a channel drops it whoever shares the channel, and once over the sharing is judged", async () => {
    const stopped = (is: boolean) =>
      client.query(
        `UPDATE surface_bindings SET mode = $2,
           emergency_stopped_at = CASE WHEN $3 THEN now() END,
           emergency_stop_reason = CASE WHEN $3 THEN 'stop' END WHERE id = $1`,
        [place.bindingId, is ? "off" : "on", is],
      );
    const next = async (n: number) =>
      due({ topic: await followUpThread(db, world, `1700000000.00091${n}`) });
    for (const [n, sharing] of (["external", null] as const).entries()) {
      await stopped(true);
      expect(await wake(await next(2 * n), { sharing })).toEqual(
        dropped("agent_stopped"),
      );
      await stopped(false);
      expect(await wake(await next(2 * n + 1), { sharing })).toEqual(
        sharing === null
          ? { outcome: "wait", on: "sharing" }
          : dropped("channel_shared"),
      );
    }
    expect(await ownTurns()).toEqual([]);
  });

  test.each([
    [
      "the channel archived",
      "UPDATE conversations SET channel_state = 'archived' WHERE id = $1",
      "conversation",
    ],
    [
      "the binding revoked",
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE id = $1",
      "binding",
    ],
    [
      "the binding not ready",
      "UPDATE surface_bindings SET status = 'failed' WHERE id = $1",
      "binding",
    ],
    [
      "the channel's mode off",
      "UPDATE surface_bindings SET mode = 'off' WHERE id = $1",
      "binding",
    ],
    [
      "the bot out of the channel",
      "UPDATE surface_bindings SET membership = 'awaiting_invite' WHERE id = $1",
      "binding",
    ],
    [
      "the app's install revoked",
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE id = $1",
      "installation",
    ],
  ] as const)("%s drops it: channel_unreachable", async (_what, change, of) => {
    const followUp = await due();
    await client.query(change, [
      of === "conversation"
        ? world.conversationId
        : of === "binding"
          ? place.bindingId
          : place.installationId,
    ]);
    expect(await wake(followUp)).toEqual(dropped("channel_unreachable"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("channel_unreachable"));
    expect(await ownTurns()).toEqual([]);
  });

  test("a channel another organization came into since it was set drops it with that reason, whether Slack says so now or its binding already does", async () => {
    const asked = await due();
    expect(await wake(asked, { sharing: "external" })).toEqual(
      dropped("channel_shared"),
    );
    expect(await rowOf(asked.id)).toEqual(droppedRow("channel_shared"));
    const heard = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
    });
    const shared = (since: string) =>
      client.query(
        `UPDATE surface_bindings
         SET external_shared = true, shared_since = ${since} WHERE id = $1`,
        [place.bindingId],
      );
    await shared("now()");
    expect(await wake(heard)).toEqual(dropped("channel_shared"));
    expect(await ownTurns()).toEqual([]);
    // One set after the channel came to be shared goes on in it.
    const since = await due({
      topic: await followUpThread(db, world, "1700000000.000901"),
    });
    await shared("now() - interval '1 year'");
    expect((await wake(since)).outcome).toBe("issued");
  });

  test("a channel nobody could say of whether it is shared: it waits while in time, then is dropped with that reason", async () => {
    const followUp = await due();
    expect(await wake(followUp, { sharing: null })).toEqual({
      outcome: "wait",
      on: "sharing",
    });
    expect(await rowOf(followUp.id)).toMatchObject({ state: "pending" });
    expect(
      await wake(followUp, { sharing: null, late: true, turn: null }),
    ).toEqual(dropped("sharing_unconfirmed"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("sharing_unconfirmed"));
    expect(await ownTurns()).toEqual([]);
  });

  test("a follow-up in a one-to-one conversation is never woken: channel_unreachable", async () => {
    const person = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'person')",
      [person, `${person}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [world.workspaceId, person],
    );
    const dm = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "dm",
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      personUserId: person,
    });
    const dmTopic = randomUUID() as ConversationTopicId;
    await client.query(
      `INSERT INTO conversation_topics (id, workspace_id, agent_id,
         conversation_id, conversation_kind)
       VALUES ($1, $2, $3, $4, 'dm')`,
      [dmTopic, world.workspaceId, world.agentId, dm.id],
    );
    // No set writes one in a DM: moved there after.
    const followUp = await due();
    await client.query(
      "UPDATE conversation_follow_ups SET conversation_id = $2, topic_id = $3 WHERE id = $1",
      [followUp.id, dm.id, dmTopic],
    );
    expect(await wake(followUp)).toEqual(dropped("channel_unreachable"));
    expect(await rowOf(followUp.id)).toEqual(droppedRow("channel_unreachable"));
    expect(await ownTurns()).toEqual([]);
  });

  test("in a private channel it wakes only for one who asked and is in it now: no answer waits while in time, one who left drops it, and a public channel asks no one", async () => {
    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'private_channel' WHERE id = $1",
      [place.bindingId],
    );
    const followUp = await due();
    for (const asker of [null, "unconfirmed"] as const) {
      expect(await wake(followUp, { asker })).toEqual({
        outcome: "wait",
        on: "asker",
      });
    }
    expect(await ownTurns()).toEqual([]);
    expect((await wake(followUp, { asker: "member" })).outcome).toBe("issued");

    const left = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
    });
    expect(await wake(left, { asker: "not_member" })).toEqual(
      dropped("asker_gone"),
    );
    const unanswered = await due({
      topic: await followUpThread(db, world, "1700000000.000901"),
    });
    expect(
      await wake(unanswered, { asker: "unconfirmed", late: true, turn: null }),
    ).toEqual(dropped("channel_unreachable"));

    await client.query(
      "UPDATE surface_bindings SET surface_kind = 'public_channel' WHERE id = $1",
      [place.bindingId],
    );
    const open = await due({
      topic: await followUpThread(db, world, "1700000000.000902"),
    });
    expect((await wake(open, { asker: null })).outcome).toBe("issued");
  });

  test("one a guest set, or asked for first, is dropped, its row kept; a member's in the same channel wakes, and with guest use open so does a guest's", async () => {
    await allowGuests(db, world.workspaceId, true);
    let threads = 0;
    const askedBy = async (
      kind: "guest" | "member",
      by: "arming turn" | "first asker" | "first asker, not linked",
    ) => {
      threads += 1;
      const followUp = await due({
        topic: await followUpThread(db, world, `1700000001.00000${threads}`),
      });
      if (by === "arming turn") {
        await client.query(
          `UPDATE conversation_turns SET slack_subject = $2::jsonb
           WHERE id = (SELECT armed_turn_id FROM conversation_follow_ups
             WHERE id = $1)`,
          [
            followUp.id,
            JSON.stringify({ subject: { surface: { slack_user_kind: kind } } }),
          ],
        );
      } else {
        const userId = idOf(await person(db, world.workspaceId, "member"));
        await linkSlackAccount(db, { ...world, userId, kind });
        await client.query(
          by === "first asker"
            ? `UPDATE conversation_follow_ups
               SET asked_by_kind = 'user', asked_by_id = $2 WHERE id = $1`
            : `UPDATE conversation_follow_ups
               SET asked_by_kind = 'slack_user', asked_by_id = la.external_user_id
               FROM linked_accounts la
               WHERE conversation_follow_ups.id = $1 AND la.user_id = $2::uuid`,
          [followUp.id, userId],
        );
      }
      return followUp;
    };
    for (const by of [
      "arming turn",
      "first asker",
      "first asker, not linked",
    ] as const) {
      const guests = await askedBy("guest", by);
      expect(await wake(guests), by).toEqual(dropped("asker_gone"));
      expect(await rowOf(guests.id)).toEqual(droppedRow("asker_gone"));
      expect((await wake(await askedBy("member", by))).outcome).toBe("issued");
      const letIn = await askedBy("guest", by);
      expect((await withGuestUseOpen(() => wake(letIn))).outcome).toBe(
        "issued",
      );
    }
  }, 60_000);

  describe("[보안] for a person of the workspace", () => {
    let userId: string;
    let threads = 0;

    /** One the person asked for, in a public channel of a published agent. */
    const asked = async () => {
      threads += 1;
      const followUp = await due({
        topic: await followUpThread(db, world, `1700000002.00000${threads}`),
      });
      await client.query(
        `UPDATE conversation_follow_ups
         SET asked_by_kind = 'user', asked_by_id = $2 WHERE id = $1`,
        [followUp.id, userId],
      );
      return followUp;
    };
    const setDisabled = (disabled: boolean) =>
      client.query(
        `UPDATE memberships SET disabled_at = CASE WHEN $2 THEN now() END
         WHERE user_id = $1`,
        [userId, disabled],
      );
    const usedBy = (scope: "private" | "workspace") =>
      client.query(
        `INSERT INTO agent_usage (agent_id, workspace_id, scope)
         VALUES ($1, $2, $3)
         ON CONFLICT (agent_id) DO UPDATE SET scope = excluded.scope`,
        [world.agentId, world.workspaceId, scope],
      );

    beforeEach(async () => {
      threads = 0;
      userId = idOf(await person(db, world.workspaceId, "member"));
    });

    test("it wakes while they may use the agent", async () => {
      expect((await wake(await asked())).outcome).toBe("issued");
    });

    test.each([
      [
        "who was deactivated",
        () => setDisabled(true),
        () => setDisabled(false),
      ],
      [
        "who may not use the agent now",
        () => usedBy("private"),
        () => usedBy("workspace"),
      ],
    ])(
      "one %s: it ends with that reason and no line, and never wakes again",
      async (_who, lose, regain) => {
        const followUp = await asked();
        await lose();
        expect(await wake(followUp)).toEqual(dropped("asker_gone"));
        expect(await rowOf(followUp.id)).toEqual(droppedRow("asker_gone"));
        const posts = await client.query("SELECT 1 FROM slack_outbox");
        expect(posts.rows).toEqual([]);
        await regain();
        expect(await wake(followUp)).toEqual({ outcome: "gone" });
        expect(await ownTurns()).toEqual([]);
        expect((await wake(await asked())).outcome).toBe("issued");
      },
    );

    test("one removed from the workspace: it ends with that reason", async () => {
      const followUp = await asked();
      await client.query("DELETE FROM memberships WHERE user_id = $1", [
        userId,
      ]);
      expect(await wake(followUp)).toEqual(dropped("asker_gone"));
    });

    test("a read of their right that fails ends nothing: the next one wakes it", async () => {
      const followUp = await asked();
      await client.query("ALTER TABLE agent_usage RENAME TO agent_usage_away");
      await expect(wake(followUp)).rejects.toThrow();
      await client.query("ALTER TABLE agent_usage_away RENAME TO agent_usage");
      expect((await rowOf(followUp.id))?.state).toBe("pending");
      expect((await wake(followUp)).outcome).toBe("issued");
    });

    test.each(["guest", "external"] as const)(
      "one Slack now says is %s is held to the guest setting, and one it says nothing of is as they were",
      async (kind) => {
        await allowGuests(db, world.workspaceId, true);
        const untold = await asked();
        const followUp = await asked();
        await linkSlackAccount(db, { ...world, userId, kind: "untold" });
        expect((await wake(untold)).outcome).toBe("issued");
        await linkSlackAccount(db, { ...world, userId, kind });
        const letIn = await asked();
        expect((await wake(followUp)).outcome).toBe("dropped");
        expect((await withGuestUseOpen(() => wake(letIn))).outcome).toBe(
          "issued",
        );
      },
    );
  });

  test.each(["shadow", "off"])(
    "a conversation rollout of %s drops it: conversation_off",
    async (rollout) => {
      const followUp = await due();
      await client.query(
        "UPDATE agents SET conversation_rollout = $2 WHERE id = $1",
        [world.agentId, rollout],
      );
      expect(await wake(followUp)).toEqual(dropped("conversation_off"));
      expect(await rowOf(followUp.id)).toEqual(droppedRow("conversation_off"));
      expect(await ownTurns()).toEqual([]);
    },
  );

  test.each(["agent_stopped", "no_admin", "budget_refused"] as const)(
    "a block read outside the store drops it with its reason: %s",
    async (block) => {
      const followUp = await due();
      expect(await wake(followUp, { block })).toEqual(dropped(block));
      expect(await rowOf(followUp.id)).toEqual(droppedRow(block));
      expect(await ownTurns()).toEqual([]);
    },
  );

  test("while the provider refuses the agent's connection it waits in time, and past its grace ends as provider_refused with nothing said in its thread", async () => {
    const followUp = await due();
    const block = "provider_refused";
    expect(await wake(followUp, { block })).toEqual({
      outcome: "wait",
      on: "connection",
    });
    expect((await rowOf(followUp.id))?.state).toBe("pending");
    expect(
      await createPostgresLateFollowUps(db)(followUp, {
        attempt: 1,
        block,
        asker: null,
        sharing: "internal",
        dryRun: false,
        claimMs: MINUTE,
      }),
    ).toEqual(dropped(block));
    expect(await rowOf(followUp.id)).toEqual(droppedRow(block));
    expect(await ownTurns()).toEqual([]);
    expect(
      (
        await client.query(
          "SELECT 1 FROM slack_outbox WHERE workspace_id = $1",
          [world.workspaceId],
        )
      ).rows,
    ).toEqual([]);
  });

  test("past its grace nothing runs: it is dropped as server_down with one grey line in its thread, in the agent's notice language, and none the second time", async () => {
    const followUp = await due({ agoMs: 11 * MINUTE });
    const late = createPostgresLateFollowUps(db);
    const input = {
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      dryRun: false,
      claimMs: MINUTE,
    } as const;
    expect(await late(followUp, input)).toEqual({
      outcome: "dropped",
      reason: "server_down",
      line: {
        installationId: place.installationId,
        channelId: FOLLOW_UP_CHANNEL,
        threadTs: THREAD_TS,
      },
    });
    expect(await late(followUp, input)).toEqual({ outcome: "gone" });
    expect(await rowOf(followUp.id)).toEqual(droppedRow("server_down"));
    expect(await ownTurns()).toEqual([]);
    const lines = await client.query(
      `SELECT kind, channel_id, thread_ts, body->>'text' AS text,
         body->>'look' AS look, dedupe_key, session_id
       FROM slack_outbox WHERE workspace_id = $1`,
      [world.workspaceId],
    );
    expect(lines.rows).toEqual([
      {
        kind: "conversation_reply",
        channel_id: FOLLOW_UP_CHANNEL,
        thread_ts: THREAD_TS,
        text: SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].followUpServerDown,
        look: "notice",
        dedupe_key: followUpDownKey(followUp.id),
        session_id: null,
      },
    ]);
  });

  const cancelInThread = () =>
    createPostgresToldFollowUps(db).cancelAtomic({
      workspaceId: world.workspaceId,
      target: { agentId: world.agentId, topicId, asker: followUpAsker() },
      by: { kind: "agent" },
    });
  const outbox = async () =>
    (
      await client.query<Record<string, unknown>>(
        `SELECT kind, status, channel_id, thread_ts, body->>'text' AS text,
           body->>'look' AS look, dedupe_key
         FROM slack_outbox WHERE workspace_id = $1`,
        [world.workspaceId],
      )
    ).rows;

  test.each(["ko", "en", "ja"] as const)(
    "the agent's cancel leaves one grey line in its thread in %s, without the note, kept when its turn ends quiet, and none the second time",
    async (language) => {
      const releaseId = await makeFixtureRelease(db, {
        workspaceId: world.workspaceId,
        card: { language },
      });
      // Lends this agent the fixture's release for its language: with the
      // foreign key on, an agent takes a release of its own alone.
      await client.exec("SET session_replication_role = replica");
      await client.query(
        "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
        [world.agentId, releaseId],
      );
      // A notice reads the language from the release's snapshot.
      await client.query(
        "UPDATE agent_releases SET runtime_config_snapshot = runtime_config_snapshot || $2::jsonb WHERE id = $1",
        [releaseId, JSON.stringify({ language })],
      );
      await client.exec("SET session_replication_role = origin");
      const followUp = await due({ agoMs: -MINUTE });
      const turnId = await followUpTurn(db, world, topicId);
      expect((await cancelInThread())?.followUp.id).toBe(followUp.id);
      await endedConversationTurn(db, {
        turnId,
        end: {
          state: "decided",
          decision: "no_reply",
          reason: "asked to",
          answer: null,
        },
      });
      expect(await cancelInThread()).toBeNull();
      expect(await outbox()).toEqual([
        {
          kind: "conversation_reply",
          status: "pending",
          channel_id: FOLLOW_UP_CHANNEL,
          thread_ts: THREAD_TS,
          // The line's words alone: nothing of the note.
          text: SLACK_NOTICE_MESSAGES[language].followUpCancelled,
          look: "notice",
          dedupe_key: followUpCancelledKey(followUp.id),
        },
      ]);
    },
  );

  /**
   * The follow-up the last of `answers.length` woken turns set, due: a
   * person's is first, and each turn it wakes sets the next as it answers
   * (null: stays quiet).
   */
  async function chain(
    answers: (string | null)[],
    from?: FollowUpRecord,
  ): Promise<FollowUpRecord> {
    let followUp = from ?? (await due());
    for (const answer of answers) {
      const turn = turnWrite();
      expect((await wake(followUp, { turn })).outcome).toBe("issued");
      const next = await followUpArm(db, followUpArmInput(world, turn.turnId));
      if (next.outcome !== "armed") throw new Error(next.outcome);
      await endedConversationTurn(db, {
        turnId: turn.turnId,
        end: {
          state: "decided",
          decision: answer === null ? "no_reply" : "reply",
          reason: null,
          answer,
        },
      });
      followUp = next.followUp;
      await followUpDueSince(db, followUp.id, MINUTE);
    }
    return followUp;
  }
  const posted = (agoMs: number, fromBot = false) =>
    followUpPost(db, world, { threadTs: THREAD_TS, agoMs, fromBot });

  test.each([
    [
      "a week after the last person's post",
      "thread_quiet",
      "followUpHeldQuiet",
    ],
    ["after three quiet turns", "waits_for_person", "followUpHeldSame"],
  ] as const)(
    "a woken turn's follow-up due %s is held with its note, calling the one who asked in one grey line of its thread, and no turn is written",
    async (_when, reason, message) => {
      await posted(reason === "thread_quiet" ? FOLLOW_UP_THREAD_QUIET_MS : 60);
      // A bot's post is no person's.
      await posted(0, true);
      const followUp = await chain(
        reason === "thread_quiet" ? [null] : [null, null, null],
      );
      const turns = (await ownTurns()).length;
      expect(await wake(followUp, { dryRun: true })).toMatchObject({
        outcome: "held",
        reason,
      });
      expect(await outbox()).toEqual([]);
      expect(await wake(followUp)).toMatchObject({ outcome: "held", reason });
      expect(await wake(followUp)).toEqual({ outcome: "gone" });
      expect(await rowOf(followUp.id)).toEqual({
        state: "held",
        end_reason: reason,
        note: "check whether the pull request merged",
        woken_turn_id: null,
        ended: false,
      });
      expect(await ownTurns()).toHaveLength(turns);
      expect(await outbox()).toEqual([
        {
          kind: "conversation_reply",
          status: "pending",
          channel_id: FOLLOW_UP_CHANNEL,
          thread_ts: THREAD_TS,
          text: `<@${FOLLOW_UP_ASKER}> ${SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE][message]}`,
          look: "notice",
          dedupe_key: followUpHeldKey(followUp.armedTurnId),
        },
      ]);
    },
  );

  test("a woken turn's follow-up wakes short of a week after a person's post, after two quiet turns, and after three with a person's post between", async () => {
    await posted(FOLLOW_UP_THREAD_QUIET_MS - MINUTE);
    const second = await chain([null, null]);
    expect(await wake(second, { dryRun: true })).toEqual({
      outcome: "would_wake",
    });
    const third = await chain([null], second);
    expect(await wake(third, { dryRun: true })).toMatchObject({
      outcome: "held",
      reason: "waits_for_person",
    });
    await posted(0);
    expect(await wake(third)).toMatchObject({ outcome: "issued" });
  });

  test("one a person set is not held in a thread quiet for weeks, nor one whose turn was written before its thread went quiet", async () => {
    await posted(3 * FOLLOW_UP_THREAD_QUIET_MS);
    expect((await wake(await due())).outcome).toBe("issued");

    await posted(0);
    const written = await chain([null]);
    expect((await wake(written)).outcome).toBe("issued");
    await client.query("DELETE FROM slack_inbound_events");
    expect((await wake(written, { claimMs: 0 })).outcome).toBe("issued");
  });

  test("a set refused for a person leaves it held with its note in place of the one that woke the turn, its line once however often it asks, until a person sets another", async () => {
    const woke = await due();
    const turn = turnWrite();
    await wake(woke, { turn });
    const told = createPostgresToldFollowUps(db);
    const ask = async (note: string) => {
      const asked = await followUpHeld(db, turn.turnId);
      try {
        return await told.armAtomic({
          ...followUpArmInput(world, turn.turnId, {
            note,
            hold: "thread_quiet",
          }),
          holder: asked.holder,
        });
      } finally {
        await asked.release();
      }
    };
    await ask("look again tomorrow");
    const last = await ask("look again next week");
    if (last.outcome !== "armed") throw new Error(last.outcome);
    expect((await rowOf(woke.id))?.state).toBe("replaced");
    expect(await rowOf(last.followUp.id)).toMatchObject({
      state: "held",
      end_reason: "thread_quiet",
      note: "look again next week",
    });
    expect((await outbox()).map((line) => line.dedupe_key)).toEqual([
      followUpHeldKey(turn.turnId),
    ]);
    const again = await due();
    expect((await rowOf(last.followUp.id))?.state).toBe("replaced");
    expect((await rowOf(again.id))?.state).toBe("pending");
  });

  test("a cancel that ends nothing writes no line, and one where the agent is no longer bound ends it with none", async () => {
    expect(await cancelInThread()).toBeNull();
    const followUp = await due({ agoMs: -MINUTE });
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE id = $1",
      [place.bindingId],
    );
    expect((await cancelInThread())?.followUp.id).toBe(followUp.id);
    expect(await outbox()).toEqual([]);
  });

  test("a late follow-up whose place no longer holds gets its own reason and no grey line", async () => {
    const followUp = await due({ agoMs: 11 * MINUTE });
    await client.query(
      "UPDATE surface_bindings SET mode = 'off' WHERE id = $1",
      [place.bindingId],
    );
    expect(
      await createPostgresLateFollowUps(db)(followUp, {
        attempt: 1,
        block: null,
        asker: null,
        sharing: "internal",
        dryRun: false,
        claimMs: MINUTE,
      }),
    ).toEqual(dropped("channel_unreachable"));
    const lines = await client.query(
      "SELECT count(*)::int AS n FROM slack_outbox",
    );
    expect(lines.rows).toEqual([{ n: 0 }]);
  });

  test("a dry run judges and writes nothing: no turn, permit, grey line or change of the follow-up", async () => {
    const wakes = await due();
    expect(await wake(wakes, { dryRun: true })).toEqual({
      outcome: "would_wake",
    });
    const stopped = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
      agoMs: 11 * MINUTE,
    });
    expect(
      await createPostgresLateFollowUps(db)(stopped, {
        attempt: 1,
        block: null,
        asker: null,
        sharing: "internal",
        dryRun: true,
        claimMs: MINUTE,
      }),
    ).toMatchObject({ outcome: "dropped", reason: "server_down" });
    expect(await wake(wakes, { dryRun: true, block: "no_admin" })).toEqual(
      dropped("no_admin"),
    );
    for (const followUp of [wakes, stopped]) {
      expect(await rowOf(followUp.id)).toMatchObject({
        state: "pending",
        woken_turn_id: null,
        ended: false,
      });
    }
    const written = await client.query(
      `SELECT (SELECT count(*)::int FROM conversation_turns
           WHERE requester_kind = 'agent') AS turns,
         (SELECT count(*)::int FROM conversation_turn_permits) AS permits,
         (SELECT count(*)::int FROM slack_outbox) AS lines`,
    );
    expect(written.rows).toEqual([{ turns: 0, permits: 0, lines: 0 }]);
  });

  test("a turn written and not queued is its writer's while the claim holds; past it the same turn is taken over under the new permit, never a second turn", async () => {
    const followUp = await due();
    const first = turnWrite();
    expect((await wake(followUp, { turn: first })).outcome).toBe("issued");
    expect(await wake(followUp)).toEqual({ outcome: "wait", on: "writer" });
    const second = turnWrite();
    expect(await wake(followUp, { turn: second, claimMs: 0 })).toMatchObject({
      outcome: "issued",
      turnId: first.turnId,
    });
    expect((await ownTurns()).map((turn) => turn.id)).toEqual([first.turnId]);
    const permits = await client.query<{
      turn_id: string;
      token_hash: Uint8Array;
    }>("SELECT turn_id, token_hash FROM conversation_turn_permits");
    expect(permits.rows.map((row) => row.turn_id)).toEqual([first.turnId]);
    expect(Buffer.from(permits.rows[0]?.token_hash ?? [])).toEqual(
      Buffer.from(second.tokenHash),
    );
  });

  test("a try the line ended untaken gives way to the next: a new turn under the next attempt, the follow-up naming it", async () => {
    const followUp = await due();
    const first = turnWrite();
    await wake(followUp, { turn: first });
    await followUpQueuedTry(db, {
      followUpId: followUp.id,
      turnId: first.turnId,
      topicId,
      agentId: world.agentId,
      ended: "not_taken",
    });
    expect(await store().tryOf(followUp.id)).toEqual({
      turnId: first.turnId,
      attempt: 1,
      state: "running",
      queued: false,
      endReason: "not_taken",
    });
    // A pass that read the line before the first try was in it.
    expect(await wake(followUp)).toEqual({ outcome: "wait", on: "writer" });
    const second = turnWrite();
    expect(await wake(followUp, { turn: second, attempt: 2 })).toMatchObject({
      outcome: "issued",
      turnId: second.turnId,
    });
    expect((await rowOf(followUp.id))?.woken_turn_id).toBe(second.turnId);
  });

  test.each(["queued", "leased"] as const)(
    "a try %s since the pass read the line is left as it is: no second turn, and nothing drops the follow-up, late either",
    async (state) => {
      const followUp = await due();
      const first = turnWrite();
      await wake(followUp, { turn: first });
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId: first.turnId,
        topicId,
        agentId: world.agentId,
        state,
      });
      for (const late of [false, true]) {
        expect(
          await wake(followUp, { late, block: "no_admin", claimMs: 0 }),
        ).toEqual({ outcome: "wait", on: "writer" });
      }
      expect(await wake(followUp)).toEqual({ outcome: "wait", on: "writer" });
      expect((await ownTurns()).map((turn) => turn.id)).toEqual([first.turnId]);
      expect(await rowOf(followUp.id)).toMatchObject({
        state: "pending",
        woken_turn_id: first.turnId,
      });
    },
  );

  test("its latest try reads as held by the line while it waits there or a runtime has it, and none before one is queued", async () => {
    const followUp = await due();
    expect(await store().tryOf(followUp.id)).toBeNull();
    const turn = turnWrite();
    await wake(followUp, { turn });
    expect(await store().tryOf(followUp.id)).toBeNull();
    await followUpQueuedTry(db, {
      followUpId: followUp.id,
      turnId: turn.turnId,
      topicId,
      agentId: world.agentId,
    });
    const held: FollowUpTryRead = {
      turnId: turn.turnId,
      attempt: 1,
      state: "running",
      queued: true,
      endReason: null,
    };
    expect(await store().tryOf(followUp.id)).toEqual(held);
    await client.query(
      `UPDATE conversation_turn_queue SET state = 'leased',
         turn_nonce = NULL, turn_ciphertext = NULL,
         lease_id = gen_random_uuid(), runtime_id = gen_random_uuid(),
         lease_expires_at = now() + interval '3 minutes'
       WHERE turn_id = $1`,
      [turn.turnId],
    );
    expect(await store().tryOf(followUp.id)).toEqual(held);
  });

  test("a try that ran ends the follow-up woken once, with no note; one no longer pending is left as it is", async () => {
    const followUp = await due();
    const turn = turnWrite();
    await wake(followUp, { turn });
    const woken = { id: followUp.id, turnId: turn.turnId };
    expect(await store().wokenAtomic(woken)).toBe(true);
    expect(await store().wokenAtomic(woken)).toBe(false);
    expect(await rowOf(followUp.id)).toEqual({
      state: "woken",
      end_reason: null,
      note: null,
      woken_turn_id: turn.turnId,
      ended: true,
    });
    const cancelled = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
    });
    await store().cancelAtomic({
      workspaceId: world.workspaceId,
      target: { id: cancelled.id },
      by: { kind: "agent" },
    });
    expect(
      await store().wokenAtomic({ id: cancelled.id, turnId: turn.turnId }),
    ).toBe(false);
    expect((await rowOf(cancelled.id))?.state).toBe("cancelled");
  });

  test("the due ones are read a page at a time, the earliest first, with where each would wake; one not due or not pending is not among them", async () => {
    const threads = ["1700000000.000900", "1700000000.000901"];
    const later = await due({ agoMs: MINUTE });
    const earlier = await due({
      topic: await followUpThread(db, world, threads[0] as string),
      agoMs: 5 * MINUTE,
    });
    await due({
      topic: await followUpThread(db, world, threads[1] as string),
      agoMs: -MINUTE,
    });
    const first = await store().due(1);
    expect(first.map((read) => read.followUp.id)).toEqual([earlier.id]);
    expect(first[0]).toMatchObject({
      channelId: FOLLOW_UP_CHANNEL,
      binding: {
        installationId: place.installationId,
        private: false,
        externalShared: false,
        sharingObservedAt: null,
      },
    });
    const second = await store().due(1, first[0]?.followUp);
    expect(second.map((read) => read.followUp.id)).toEqual([later.id]);
    expect(await store().due(1, second[0]?.followUp)).toEqual([]);
    await client.query(
      "UPDATE surface_bindings SET status = 'revoked', revoked_at = now() WHERE id = $1",
      [place.bindingId],
    );
    expect((await store().due(1))[0]?.binding).toBeNull();
  });

  test("a deleted post drops the pending follow-ups that rest on it, in that channel alone", async () => {
    const answered = await due({ agoMs: -MINUTE });
    const read = await due({
      topic: await followUpThread(db, world, "1700000000.000900"),
      agoMs: -MINUTE,
    });
    const marks = createPostgresSlackSourceMarkStore(db);
    const mark = {
      workspaceId: world.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      ts: READ_TS,
      at: new Date(),
    };
    await marks.markDeleted({ ...mark, channelId: "C0OTHER" });
    expect((await rowOf(read.id))?.state).toBe("pending");
    // The post it answered, by its ts in another channel, is another post.
    await marks.markDeleted({ ...mark, ts: SOURCE_TS, channelId: "C0OTHER" });
    expect((await rowOf(answered.id))?.state).toBe("pending");
    await marks.markDeleted({ ...mark, channelId: FOLLOW_UP_CHANNEL });
    // Both arming turns read it.
    expect(await rowOf(read.id)).toEqual(droppedRow("source_deleted"));
    expect(await rowOf(answered.id)).toEqual(droppedRow("source_deleted"));
  });

  test("a deleted post the follow-up's arming turn answered drops it, and one it rests on nowhere leaves it", async () => {
    const followUp = await due({ agoMs: -MINUTE });
    const marks = createPostgresSlackSourceMarkStore(db);
    const mark = {
      workspaceId: world.workspaceId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
      at: new Date(),
    };
    await marks.markDeleted({ ...mark, ts: "1700000000.000999" });
    expect((await rowOf(followUp.id))?.state).toBe("pending");
    await marks.markDeleted({ ...mark, ts: SOURCE_TS });
    expect(await rowOf(followUp.id)).toEqual(droppedRow("source_deleted"));
  });

  test("a closed app's agent has its pending follow-ups dropped at once, notes gone, and no other agent's", async () => {
    const mine = await due({ agoMs: -MINUTE });
    const other = await followUpWorld(db);
    const otherTopic = await followUpThread(db, other, THREAD_TS);
    const theirs = await followUpArm(
      db,
      followUpArmInput(other, await followUpTurn(db, other, otherTopic)),
    );
    if (theirs.outcome !== "armed") throw new Error(theirs.outcome);
    // Another agent of the same workspace, in the same channel.
    const neighbourId = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId: world.workspaceId,
      managingTeamId: await fixtureTeam(db, world.workspaceId),
      slug: "neighbour",
      name: "neighbour",
      status: "active",
    });
    const neighbourConversation = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: world.workspaceId,
      agentId: neighbourId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
    });
    const neighbour: FollowUpWorld = {
      workspaceId: world.workspaceId,
      agentId: neighbourId,
      conversationId: neighbourConversation.id,
    };
    const neighbours = await followUpArm(
      db,
      followUpArmInput(
        neighbour,
        await followUpTurn(
          db,
          neighbour,
          await followUpThread(db, neighbour, THREAD_TS),
        ),
      ),
    );
    if (neighbours.outcome !== "armed") throw new Error(neighbours.outcome);
    expect(await dropFollowUpsOfAgent(db, world, "channel_unreachable")).toBe(
      1,
    );
    expect(await rowOf(mine.id)).toEqual(droppedRow("channel_unreachable"));
    expect((await rowOf(theirs.followUp.id))?.state).toBe("pending");
    expect((await rowOf(neighbours.followUp.id))?.state).toBe("pending");
  });

  describe("a drop ends the try not started, as a cancel does", () => {
    const tryOf = async (turnId: string) =>
      (
        await client.query<{
          state: string;
          end_reason: string | null;
          queue_state: string | null;
        }>(
          `SELECT t.state, t.end_reason, q.state AS queue_state
           FROM conversation_turns t
           LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
           WHERE t.id = $1`,
          [turnId],
        )
      ).rows[0];
    const ended = (queue: string | null) => ({
      state: "no_decision",
      end_reason: "interrupted",
      queue_state: queue,
    });

    /** A due follow-up woken in `topic`, its try where `line` says. */
    async function wokenIn(
      topic: ConversationTopicId,
      line: "queued" | "leased" | "unqueued",
    ) {
      const followUp = await due({ topic });
      const turn = turnWrite();
      expect((await wake(followUp, { turn })).outcome).toBe("issued");
      if (line !== "unqueued") {
        await followUpQueuedTry(db, {
          followUpId: followUp.id,
          turnId: turn.turnId,
          topicId: topic,
          agentId: world.agentId,
          state: line,
        });
      }
      return { id: followUp.id, turnId: turn.turnId };
    }
    const threeThreads = async () => ({
      queued: await wokenIn(topicId, "queued"),
      unqueued: await wokenIn(
        await followUpThread(db, world, "1700000000.000900"),
        "unqueued",
      ),
      leased: await wokenIn(
        await followUpThread(db, world, "1700000000.000901"),
        "leased",
      ),
    });
    const closeApp = (on: Database) =>
      closeSlackApp(on, {
        workspaceId: world.workspaceId,
        slackAppId: randomUUID(),
        appId: null,
        agentId: world.agentId,
        closedBy: null,
      });
    const deletePost = (on: Database, ts = READ_TS) =>
      createPostgresSlackSourceMarkStore(on).markDeleted({
        workspaceId: world.workspaceId,
        teamId: FOLLOW_UP_TEAM,
        channelId: FOLLOW_UP_CHANNEL,
        ts,
        at: new Date(),
      });

    for (const [what, run, reason] of [
      ["a deleted post", deletePost, "source_deleted"],
      ["a closed app", closeApp, "channel_unreachable"],
    ] as const) {
      test(`${what} ends, in each thread at once, the try waiting in the line and the one written and not queued yet; one a runtime holds runs on`, async () => {
        const { queued, unqueued, leased } = await threeThreads();
        await run(db);
        expect(await tryOf(queued.turnId)).toEqual(ended("ended"));
        expect(await tryOf(unqueued.turnId)).toEqual(ended(null));
        expect(await tryOf(leased.turnId)).toEqual({
          state: "running",
          end_reason: null,
          queue_state: "leased",
        });
        for (const { id, turnId } of [queued, unqueued, leased]) {
          expect(await rowOf(id)).toEqual({
            ...droppedRow(reason),
            woken_turn_id: turnId,
          });
        }
      });
    }

    test("the queue's lock comes before any buffer or outbox row, as a channel's emergency stop takes them; with no try to end it is not taken", async () => {
      const statements: string[] = [];
      const logged = drizzle(client, {
        schema,
        logger: { logQuery: (query) => statements.push(query) },
      }) as unknown as Database;
      const queueLock = (from: number) =>
        statements.findIndex(
          (query, at) =>
            at >= from &&
            query.includes(
              "pg_advisory_xact_lock_shared(hashtext('conversation_turn_queue'))",
            ),
        );
      const first = (from: number, ...parts: string[]) =>
        statements.findIndex(
          (query, at) =>
            at >= from && parts.some((part) => query.includes(part)),
        );

      // A follow-up never woken: its drop takes no queue lock.
      const never = await due({ agoMs: -MINUTE });
      await closeApp(logged);
      expect((await rowOf(never.id))?.state).toBe("dropped");
      expect(queueLock(0)).toBe(-1);

      await wokenIn(
        await followUpThread(db, world, "1700000000.000900"),
        "queued",
      );
      let from = statements.length;
      await closeApp(logged);
      const outbox = first(
        from,
        "slack_outbox",
        "DELETE FROM conversation_inputs",
      );
      expect(outbox).toBeGreaterThan(-1);
      expect(queueLock(from)).toBeGreaterThan(-1);
      expect(queueLock(from)).toBeLessThan(outbox);

      await wokenIn(
        await followUpThread(db, world, "1700000000.000901"),
        "queued",
      );
      from = statements.length;
      await deletePost(logged);
      const buffer = first(
        from,
        "DELETE FROM conversation_inputs",
        "input_unanswered_at = NULL",
      );
      expect(buffer).toBeGreaterThan(-1);
      expect(queueLock(from)).toBeGreaterThan(-1);
      expect(queueLock(from)).toBeLessThan(buffer);

      const unwoken = await due({
        topic: await followUpThread(db, world, "1700000000.000902"),
        agoMs: -MINUTE,
        // A set on a post already deleted is refused.
        read: "1700000000.000160",
      });
      from = statements.length;
      await deletePost(logged, SOURCE_TS);
      expect((await rowOf(unwoken.id))?.state).toBe("dropped");
      expect(queueLock(from)).toBe(-1);
    });
  });

  test("a woken turn is ended by the pass that ends the agent's own turns: due once its writer lets it go, marked unsolicited, a try a later one replaced too", async () => {
    const followUp = await due();
    const first = turnWrite();
    await wake(followUp, { turn: first });
    const statuses = createPostgresMentionTurnStatuses(db);
    const dueTurns = async () =>
      (await statuses.due(10, MINUTE, new Date())).map((turn) => ({
        turnId: turn.turnId,
        unsolicited: "unsolicited" in turn && turn.unsolicited === true,
      }));
    // Its writer's until queued.
    expect(await dueTurns()).toEqual([]);
    await statuses.releaseReset(first.turnId);
    expect(await dueTurns()).toEqual([
      { turnId: first.turnId, unsolicited: true },
    ]);
    await followUpQueuedTry(db, {
      followUpId: followUp.id,
      turnId: first.turnId,
      topicId,
      agentId: world.agentId,
      ended: "not_taken",
    });
    const second = turnWrite();
    await wake(followUp, { turn: second, attempt: 2 });
    await statuses.releaseReset(second.turnId);
    expect(
      (await dueTurns()).sort((a, b) => a.turnId.localeCompare(b.turnId)),
    ).toEqual(
      [
        { turnId: first.turnId, unsolicited: true },
        { turnId: second.turnId, unsolicited: true },
      ].sort((a, b) => a.turnId.localeCompare(b.turnId)),
    );
  });

  test.each([
    ["the rollout lowered", "rollout_lowered"],
    ["an emergency stop in its channel", "emergency_stopped"],
  ] as const)(
    "a woken turn waiting in the line is ended by %s",
    async (_what, reason) => {
      const followUp = await due();
      const turn = turnWrite();
      await wake(followUp, { turn });
      await followUpQueuedTry(db, {
        followUpId: followUp.id,
        turnId: turn.turnId,
        topicId,
        agentId: world.agentId,
      });
      await db.transaction(async (tx) => {
        if (reason === "rollout_lowered") {
          await endUnstartedAgentTurns(tx, world.agentId, reason);
        } else {
          await stopChannelConversationTurns(
            tx,
            { ...world, channelId: FOLLOW_UP_CHANNEL },
            sql`${FOLLOW_UP_TEAM}`,
          );
        }
      });
      const ended = await client.query(
        `SELECT t.state, t.end_reason, q.state AS queue_state,
         q.outcome->>'reason' AS queue_reason
       FROM conversation_turns t
       JOIN conversation_turn_queue q ON q.turn_id = t.id
       WHERE t.id = $1`,
        [turn.turnId],
      );
      expect(ended.rows).toEqual([
        {
          state: "no_decision",
          end_reason: reason,
          queue_state: "ended",
          queue_reason: reason,
        },
      ]);
    },
  );

  test("a follow-up a woken turn set goes with a delete of the conversation's records: the woken turn is of origin m2, and no row or note is left", async () => {
    const followUp = await due();
    const turn = turnWrite();
    await wake(followUp, { turn });
    const origin = await client.query(
      "SELECT origin FROM conversation_turns WHERE id = $1",
      [turn.turnId],
    );
    expect(origin.rows).toEqual([{ origin: "m2" }]);
    await store().wokenAtomic({ id: followUp.id, turnId: turn.turnId });
    const next = await followUpArm(
      db,
      followUpArmInput(world, turn.turnId, { note: "look again tomorrow" }),
    );
    expect(next).toMatchObject({
      outcome: "armed",
      followUp: { armedTurnId: turn.turnId, note: "look again tomorrow" },
    });
    await removeAllRecords(db, world.conversationId);
    const left = await client.query(
      "SELECT id, note FROM conversation_follow_ups",
    );
    expect(left.rows).toEqual([]);
  });
});
