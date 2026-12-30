import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CHANNEL_READ_WITHHELD_VALUES,
  type ConversationId,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationRuntimeIdSchema,
  conversationRuntimeTurnSchema,
  conversationTurnLeaseIdSchema,
  type SlackChannelSharing,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  type ChannelReadWithheld,
  type ConversationKey,
  type ConversationToolTurn,
  channelSharingNow,
  createConversationReadTools,
  createTopicSessionChecks,
  placeSource,
  storedSourceSet,
} from "@werft-ai/platform";
import { defaultSwitches } from "@werft-ai/platform/testing/session-tools";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  createPostgresSlackSourceMarkStore,
  purgeUnknownSlackSourceMarks,
} from "../surface/slack-source-marks.ts";
import { removeAllRecords } from "../testing/conversation-records.ts";
import { endedConversationTurn } from "../testing/conversation-turn-ends.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { createPostgresChannelSummaryStore } from "./channel-summaries.ts";
import {
  createPostgresContextFragmentSource,
  createPostgresTopicTurnContexts,
} from "./context-fragments.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { beginConversationTurn } from "./conversation-turns.ts";

const TEAM = "T0TOPIC";
const CHANNEL = "C0TOPIC";
const OTHER_CHANNEL = "C0OTHER";

/**
 * The fragment source must return earlier answers from this topic only.
 * Each turn checks whether anything the live topic session read was deleted.
 */
describe("topic turn fragments", () => {
  let client: PGlite;
  let db: Database;
  let workspaceId: string;
  let agentId: string;
  let personId: string;
  let otherPersonId: string;
  let conversationId: ConversationId;
  let topicId: ConversationTopicId;
  let tsCounter = 0;
  const ts = () => `1700000000.${String(++tsCounter).padStart(6, "0")}`;

  const place = (at: string, channel = CHANNEL) => ({
    teamId: TEAM,
    channelId: channel,
    ts: at,
  });
  const store = () => createPostgresConversationStore(db);
  const source = () => createPostgresContextFragmentSource(db);
  /** The contexts as they are wired, Slack answering `said` when asked. */
  const contexts = (said: SlackChannelSharing | null = null) =>
    createPostgresTopicTurnContexts(
      db,
      channelSharingNow({
        sharing: { sharingOf: async () => said },
        switchesOf: defaultSwitches,
      }),
    );
  const asked = {
    instructions: "",
    current: {
      inputId: null,
      body: "when was it?",
      sources: [],
      receivedAt: new Date(),
    },
  };
  const channelKey = (channel = CHANNEL) => ({
    kind: "channel" as const,
    workspaceId,
    agentId,
    teamId: TEAM,
    channelId: channel,
  });
  async function topicOf(
    conversation: ConversationId,
    channel = CHANNEL,
  ): Promise<ConversationTopicId> {
    return (
      await store().findOrCreateThreadTopic(conversation, {
        teamId: TEAM,
        channelId: channel,
        threadTs: ts(),
      })
    ).id;
  }
  /** A turn of the topic that read `read` and ended with `answer`. */
  async function answered(input: {
    answer: string;
    read?: string;
    conversation?: ConversationId;
    topic?: ConversationTopicId;
    channel?: string;
    state?: "decided" | "no_decision" | "voided_by_delete";
    overflow?: boolean;
  }): Promise<ConversationTurnId> {
    const begun = await beginConversationTurn(db, {
      workspaceId,
      agentId,
      conversationId: input.conversation ?? conversationId,
      topicId: input.topic ?? topicId,
      requester: { kind: "slack_user", id: "U0ASKER" },
      sources:
        input.read === undefined
          ? null
          : storedSourceSet({
              direct: [placeSource(place(input.read, input.channel))],
              inherited: [],
              overflow: input.overflow ?? false,
            }),
      releaseId: null,
      slackInstallationId: null,
      engagement: null,
    });
    if (begun.outcome !== "begun") throw new Error(begun.outcome);
    const state = input.state ?? "decided";
    // Answers are read in the order they ended, and PGlite's clock is in ms.
    await Bun.sleep(2);
    await endedConversationTurn(db, {
      turnId: begun.turnId,
      end:
        state === "decided"
          ? { state, decision: "reply", reason: null, answer: input.answer }
          : { state },
    });
    return begun.turnId;
  }
  const markDeleted = (at: string, channel = CHANNEL) =>
    client.query(
      "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, marked_at) VALUES ($1, $2, $3, $4, now(), now())",
      [workspaceId, TEAM, channel, at],
    );
  const answersIn = async (
    topic = topicId,
    key: ConversationKey = channelKey(),
  ) =>
    (await source().read(key, { topicId: topic })).fragments.flatMap((f) =>
      f.kind === "conversation_turn" ? [f.answer] : [],
    );
  const ref = () => ({ workspaceId, agentId, conversationId, topicId });

  afterEach(() => client.close());
  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    workspaceId = randomUUID();
    agentId = randomUUID();
    personId = randomUUID();
    otherPersonId = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme', 'acme')",
      [workspaceId],
    );
    for (const id of [personId, otherPersonId]) {
      await client.query(
        "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
        [id, `${id}@example.invalid`],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
        [workspaceId, id],
      );
    }
    const team = await fixtureTeam(db, workspaceId);
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, managing_team_id, slug, name, status) VALUES ($1, $2, $3, 'agent', 'agent', 'active')",
      ),
      [agentId, workspaceId, team],
    );
    conversationId = (await store().findOrCreateConversation(channelKey())).id;
    topicId = await topicOf(conversationId);
  }, 60_000);

  test("a topic's turn reads that topic's earlier answers, oldest first, with the sources they came from", async () => {
    const read = ts();
    const first = await answered({ answer: "first answer", read });
    await answered({ answer: "second answer" });

    const fragments = (
      await source().read(channelKey(), { topicId })
    ).fragments.filter((f) => f.kind === "conversation_turn");
    expect(
      fragments.map((f) => (f.kind === "conversation_turn" ? f.answer : null)),
    ).toEqual(["first answer", "second answer"]);
    expect(fragments[0]).toMatchObject({
      turnId: first,
      sources: [{ inputId: null, place: place(read) }],
    });
    // Without a topic, a conversation's read has no turn answers.
    expect(
      (await source().read(channelKey())).fragments.filter(
        (f) => f.kind === "conversation_turn",
      ),
    ).toEqual([]);
  });

  test("another topic's turns, another channel's and another person's DM's are not read", async () => {
    await answered({ answer: "this topic" });
    const sibling = await topicOf(conversationId);
    await answered({ answer: "a sibling topic", topic: sibling });
    const otherChannel = (
      await store().findOrCreateConversation(channelKey(OTHER_CHANNEL))
    ).id;
    const otherTopic = await topicOf(otherChannel, OTHER_CHANNEL);
    await answered({
      answer: "another channel",
      conversation: otherChannel,
      topic: otherTopic,
    });
    const dmKey = (person: string) => ({
      kind: "dm" as const,
      workspaceId,
      agentId,
      personUserId: person,
    });
    const dm = (await store().findOrCreateConversation(dmKey(otherPersonId)))
      .id;
    const dmTopic = (
      await store().findOrCreateThreadTopic(dm, {
        teamId: TEAM,
        channelId: "D0OTHER",
        threadTs: ts(),
      })
    ).id;
    await answered({
      answer: "another person's DM",
      conversation: dm,
      topic: dmTopic,
    });

    expect(await answersIn()).toEqual(["this topic"]);
    // Asked under another conversation, a topic that is not its own reads nothing.
    expect(await answersIn(dmTopic, dmKey(personId))).toEqual([]);
    expect(await answersIn(otherTopic)).toEqual([]);
  });

  async function proposed(
    state: "open" | "expired" | "withdrawn",
    options: {
      topic?: ConversationTopicId;
      past?: boolean;
      goal?: string;
      /** How long ago it was opened; the oldest is the default. */
      openedDaysAgo?: number;
      /** Another place of a turn that offered several tasks. */
      offered?: { turnId: string; seq: number };
    } = {},
  ) {
    const topic = options.topic ?? topicId;
    const turnId =
      options.offered?.turnId ??
      (await answered({ answer: "proposed", topic }));
    const id = randomUUID() as TaskProposalId;
    const source = ts();
    await client.query(
      `INSERT INTO task_proposals (id, workspace_id, agent_id, conversation_id,
         topic_id, turn_id, source_ts, draft, state, opened_at, expires_at,
         ended_at, withdrawn_reason, seq)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9,
         now() - make_interval(days => $10::int),
         now() ${options.past === true ? "- interval '1 day'" : "+ interval '1 day'"},
         ${state === "open" ? "NULL" : "now()"},
         ${state === "withdrawn" ? "'source_deleted'" : "NULL"}, $11)`,
      [
        id,
        workspaceId,
        agentId,
        conversationId,
        topic,
        turnId,
        source,
        JSON.stringify({
          goal: options.goal ?? `${state} goal`,
          doneWhen: "done",
          repository: null,
        }),
        state,
        options.openedDaysAgo ?? 2,
        options.offered?.seq ?? 0,
      ],
    );
    return { id, source, turnId };
  }
  const proposalsIn = async (topic = topicId) =>
    (await source().read(channelKey(), { topicId: topic })).fragments.filter(
      (f) => f.kind === "open_proposal",
    );

  test("a topic's turn reads the proposal open in it, as the draft and the message it was made from; one ended, past its expiry or another topic's is not read", async () => {
    await proposed("withdrawn");
    await proposed("expired");
    await proposed("open", { past: true });
    const sibling = await topicOf(conversationId);
    await proposed("open", { topic: sibling });
    const open = await proposed("open");

    expect(await proposalsIn()).toEqual([
      {
        kind: "open_proposal",
        scope: expect.any(String),
        sources: [{ inputId: null, place: place(open.source) }],
        proposalId: open.id,
        draft: { goal: "open goal", doneWhen: "done", repository: null },
        openedAt: expect.any(Date),
      },
    ]);
    // Without a topic, a conversation's read has no proposal.
    expect(
      (await source().read(channelKey())).fragments.filter(
        (f) => f.kind === "open_proposal",
      ),
    ).toEqual([]);
  });

  test("a topic's turn reads its own open proposal though another topic of the conversation opened one after it", async () => {
    await proposed("open", { goal: "own goal", openedDaysAgo: 2 });
    const sibling = await topicOf(conversationId);
    // The latest opened of the conversation: only the topic keeps it out.
    await proposed("open", {
      topic: sibling,
      goal: "sibling goal",
      openedDaysAgo: 1,
    });

    const goalsIn = async (topic: ConversationTopicId) =>
      (await proposalsIn(topic)).flatMap((f) =>
        f.kind === "open_proposal" ? [f.draft?.goal] : [],
      );
    expect(await goalsIn(topicId)).toEqual(["own goal"]);
    expect(await goalsIn(sibling)).toEqual(["sibling goal"]);
  });

  test("an introduction's tasks open together: the topic's turn reads the first it offered, whatever the order they were written in", async () => {
    const turnId = await answered({ answer: "introduced", topic: topicId });
    for (const [seq, goal] of [
      [2, "third goal"],
      [1, "second goal"],
      [0, "first goal"],
    ] as const) {
      await proposed("open", { goal, offered: { turnId, seq } });
    }
    // One statement wrote them in a post, so they share the time they opened.
    await client.query(
      "UPDATE task_proposals SET opened_at = now() - interval '2 days' WHERE turn_id = $1",
      [turnId],
    );
    const goals = (await proposalsIn()).flatMap((f) =>
      f.kind === "open_proposal" ? [f.draft?.goal] : [],
    );
    expect(goals).toEqual(["first goal"]);
  });

  test("a turn whose source is deleted, one past its source list, one with no answer, and one an owner deleted are not read", async () => {
    const read = ts();
    await answered({ answer: "from a deleted message", read });
    const elsewhere = ts();
    await answered({
      answer: "from a deleted post of another channel",
      read: elsewhere,
      channel: "C0ELSEWHERE",
    });
    await markDeleted(elsewhere, "C0ELSEWHERE");
    await answered({ answer: "unused", state: "no_decision" });
    await answered({ answer: "unused", state: "voided_by_delete" });
    await answered({ answer: "kept" });
    // Its sources past their list are not known, so neither is whether they stand.
    await answered({ answer: "past its list", read: ts(), overflow: true });
    await markDeleted(read);
    expect(await answersIn()).toEqual(["kept"]);

    expect(await source().recordsDeletedAt(ref())).toBeNull();
    await removeAllRecords(db, conversationId);
    expect(await answersIn()).toEqual([]);
    // What a live session that held those turns is dropped by.
    expect(await source().recordsDeletedAt(ref())).toBeInstanceOf(Date);
  });

  test("after its session is gone, a topic's turn starts from a context holding its earlier answer", async () => {
    await bound();
    await answered({ answer: "the deploy is at five" });
    expect(await contexts().assemble(ref(), asked)).toMatchObject({
      outcome: "assembled",
      text: expect.stringMatching(
        /\n\| \[your earlier answer\] the deploy is at five\nDATA>>>\n\n\[now\] when was it\?$/,
      ),
    });
  });

  /**
   * Binds the agent to the channel, Slack having just said it is internal.
   * `post` puts a turn's row in the outbox.
   */
  async function bound() {
    const installationId = randomUUID();
    await client.query(
      `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, status, bot_user_id, verified_at)
       VALUES ($1, $2, 'A0TOPIC', $3, 'verified', 'U0BOT', now())`,
      [installationId, workspaceId, TEAM],
    );
    await client.query(
      `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
        installation_id, external_surface_id, surface_kind, mode, listen,
        ceiling_actions, ceiling_disclosure, status, external_shared,
        external_shared_at)
       VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'mention',
        '{}', 'full', 'ready', false, now())`,
      [randomUUID(), workspaceId, agentId, installationId, CHANNEL],
    );
    const appId = randomUUID();
    await db.insert(schema.slackApps).values({
      id: appId,
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId: "A0TOPIC",
      clientId: "1.topic",
      redirectUrl: "https://example.invalid/slack/callback",
      eventsState: "verified",
    });
    /** Resolves to where in the channel Slack put it. */
    const post = async (
      turnId: ConversationTurnId | null,
      kind:
        | "conversation_reply"
        | "task_proposal"
        | "routine_proposal"
        | "channel_introduction"
        | "progress",
      text: string,
      status: "sent" | "pending" = "sent",
      dedupeKey?: string,
    ) => {
      const slackTs = ts();
      await db.insert(schema.slackOutbox).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        slackAppId: appId,
        installationId,
        kind,
        channelId: CHANNEL,
        // An introduction is a post of the channel, and opens its thread.
        threadTs: kind === "channel_introduction" ? "" : "1700000000.000001",
        body: { text },
        dedupeKey: dedupeKey ?? `${kind}:${turnId ?? slackTs}`,
        progressKey: kind === "progress" ? `progress:${slackTs}` : null,
        conversationTurnId: turnId,
        status,
        slackTs: status === "sent" ? slackTs : null,
      });
      return slackTs;
    };
    return { installationId, post };
  }

  /** Slack deleted these posts of the channel, longer ago than any mark's days. */
  async function deletedLongAgo(...posts: string[]) {
    const marks = createPostgresSlackSourceMarkStore(db);
    for (const at of posts) {
      await marks.markDeleted({ workspaceId, ...place(at), at: new Date() });
    }
    await client.query(
      "UPDATE deleted_sources SET marked_at = marked_at - interval '25 hours'",
    );
    await purgeUnknownSlackSourceMarks(db, { limit: 100, dryRun: false });
  }

  /** The earlier answers a turn starts with, and those its tools read. */
  async function answersRead(
    installationId: string,
    sharing: SlackChannelSharing | null,
  ) {
    const assembled = await contexts(sharing).assemble(ref(), asked);
    if (!("text" in assembled)) throw new Error(assembled.outcome);
    const turn: ConversationToolTurn = {
      ...ref(),
      turnId: randomUUID() as ConversationTurnId,
      requester: { kind: "agent", id: agentId },
      installationId,
      place: {
        kind: "channel",
        teamId: TEAM,
        channelId: CHANNEL,
        private: false,
      },
      thread: null,
    };
    const tools = createConversationReadTools({
      store: {
        ...createPostgresConversationReadToolStore(db),
        admit: async () => ({ outcome: "admitted", turn }),
        askersOf: async () => ({ kind: "none" }),
        addDirectSources: async () => true,
        markInternalRead: async () => true,
      },
      contexts: contexts(sharing),
      threads: {} as never,
      door: {} as never,
      sharingOf: {} as never,
    });
    const listed = await tools.call({
      runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      turnId: turn.turnId,
      leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      tool: "read_turns",
    });
    if (listed.outcome !== "read") throw new Error(listed.outcome);
    const { turns } = JSON.parse(listed.text) as {
      turns: { answer: string | null }[];
    };
    return {
      started: assembled.text
        .split("\n")
        .flatMap((line) => line.split("| [your earlier answer] ")[1] ?? []),
      listed: turns.flatMap(({ answer }) => answer ?? []).reverse(),
    };
  }

  test.each(["internal", "external", null] as const)(
    "a topic's earlier answers in a channel whose sharing is %p",
    async (sharing) => {
      const { installationId, post } = await bound();
      await client.query(
        "UPDATE surface_bindings SET external_shared_at = NULL",
      );
      for (const [answer, kind] of [
        ["a reply", "conversation_reply"],
        ["a task's card", "task_proposal"],
        ["a routine's card", "routine_proposal"],
        ["an introduction", "channel_introduction"],
      ] as const) {
        await post(await answered({ answer }), kind, answer);
      }
      await answered({ answer: "no post" });
      await post(
        await answered({ answer: "a post on its way" }),
        "conversation_reply",
        "a post on its way",
        "pending",
      );
      // A turn's one row may hold a line of the server's in place of its answer.
      await post(
        await answered({ answer: "another line's" }),
        "conversation_reply",
        "On it.",
      );

      const posted = [
        "a reply",
        "a task's card",
        "a routine's card",
        "an introduction",
      ];
      const read =
        sharing === "internal"
          ? [...posted, "no post", "a post on its way", "another line's"]
          : posted;
      expect(await answersRead(installationId, sharing)).toEqual({
        started: read,
        listed: read,
      });
    },
  );

  test.each(["internal", "external"] as const)(
    "a removed answer is no source of a later turn, in a channel that is %s",
    async (sharing) => {
      const { installationId, post } = await bound();
      if (sharing === "external") {
        await client.query(
          "UPDATE surface_bindings SET external_shared_at = NULL",
        );
      }
      const deleted: string[] = [];
      for (const kind of [
        "conversation_reply",
        "task_proposal",
        "routine_proposal",
        "channel_introduction",
      ] as const) {
        deleted.push(await post(await answered({ answer: kind }), kind, kind));
      }
      await post(
        await answered({ answer: "left up" }),
        "conversation_reply",
        "left up",
      );
      await deletedLongAgo(...deleted);
      expect(await answersRead(installationId, sharing)).toEqual({
        started: ["left up"],
        listed: ["left up"],
      });
    },
  );

  test("an open proposal whose card was removed is given as open, without its words", async () => {
    const { post } = await bound();
    const { turnId } = await proposed("open");
    const card = await post(
      turnId as ConversationTurnId,
      "task_proposal",
      "proposed",
    );
    const drafts = async () =>
      (await proposalsIn()).flatMap((f) =>
        f.kind === "open_proposal" ? [f.draft?.goal] : [],
      );
    expect(await drafts()).toEqual(["open goal"]);
    await deletedLongAgo(card);
    expect(await drafts()).toEqual([undefined]);
  });

  /** `turnId` read this channel; `refused`, how the read ended. */
  const readChannel = (
    turnId: string,
    channel: string,
    refused: ChannelReadWithheld | "channel_off" | null = null,
  ) =>
    client.query(
      `INSERT INTO conversation_turn_channel_reads
         (turn_id, team_id, channel_id, channel_name, method, posts, refused)
       VALUES ($1, $2, $3, 'read', 'history', $4, $5)`,
      [turnId, TEAM, channel, refused === "channel_off" ? 0 : 1, refused],
    );
  /** The reasons `read_turns` tells, by the turn's answer. */
  async function reasonsRead() {
    const records = await createPostgresConversationReadToolStore(
      db,
    ).endedTurns({
      turn: {
        ...ref(),
        turnId: randomUUID() as ConversationTurnId,
        requester: { kind: "agent", id: agentId },
        installationId: null,
        place: {
          kind: "channel",
          teamId: TEAM,
          channelId: CHANNEL,
          private: false,
        },
        thread: null,
      },
      topicOnly: true,
      limit: 20,
    });
    return new Map(records.map((r) => [r.turnId, [r.answer, r.reason]]));
  }

  test("what a later turn is given of an earlier one's words, by the channels that one read", async () => {
    const { installationId, post } = await bound();
    const said = async (
      answer: string,
      channel: string | null,
      status: "sent" | "pending" | null,
      refused?: ChannelReadWithheld | "channel_off",
    ) => {
      const turnId = await answered({ answer });
      await client.query(
        "UPDATE conversation_turns SET decision_reason = 'why' WHERE id = $1",
        [turnId],
      );
      if (channel !== null) await readChannel(turnId, channel, refused);
      if (status === null) return turnId;
      await post(turnId, "conversation_reply", answer, status);
      return turnId;
    };
    const shown = await said("elsewhere, up", OTHER_CHANNEL, "sent");
    const waiting = await said("elsewhere, waiting", OTHER_CHANNEL, "pending");
    const never = await said("elsewhere, no post", OTHER_CHANNEL, null);
    const held: ConversationTurnId[] = [];
    for (const why of CHANNEL_READ_WITHHELD_VALUES) {
      held.push(await said(why, OTHER_CHANNEL, null, why));
    }
    const refused = await said("refused", OTHER_CHANNEL, null, "channel_off");
    const own = await said("its own channel", CHANNEL, null);
    const none = await said("no channel", null, null);
    // One card put up another line than its answer.
    const other = await answered({ answer: "not what went up" });
    await readChannel(other, OTHER_CHANNEL);
    await post(other, "conversation_reply", "On it.");
    const gone = await answered({ answer: "elsewhere, removed" });
    await readChannel(gone, OTHER_CHANNEL);
    await deletedLongAgo(
      await post(gone, "conversation_reply", "elsewhere, removed"),
    );

    const read = ["elsewhere, up", "refused", "its own channel", "no channel"];
    expect(await answersRead(installationId, "internal")).toEqual({
      started: read,
      listed: read,
    });
    // The channel shared since: what was not posted is in no later turn.
    await client.query("UPDATE surface_bindings SET external_shared_at = NULL");
    expect(await answersRead(installationId, "external")).toEqual({
      started: ["elsewhere, up"],
      listed: ["elsewhere, up"],
    });
    expect(await reasonsRead()).toEqual(
      new Map<ConversationTurnId, (string | null)[]>([
        [none, ["no channel", "why"]],
        [own, ["its own channel", "why"]],
        [refused, ["refused", "why"]],
        [shown, ["elsewhere, up", null]],
        [waiting, [null, null]],
        [never, [null, null]],
        ...held.map((id): [ConversationTurnId, null[]] => [id, [null, null]]),
        [other, [null, null]],
      ]),
    );
  });

  test("an open proposal as a later turn is told of it, by the channels its turn read", async () => {
    const drafts = async () =>
      (await proposalsIn()).flatMap((f) =>
        f.kind === "open_proposal" ? [f.draft?.goal ?? null] : [],
      );
    const { turnId } = await proposed("open");
    await readChannel(turnId, CHANNEL);
    await readChannel(turnId, "C0OFF", "channel_off");
    expect(await drafts()).toEqual(["open goal"]);
    await readChannel(turnId, OTHER_CHANNEL);
    expect(await drafts()).toEqual([null]);
    for (const why of CHANNEL_READ_WITHHELD_VALUES) {
      await client.query(
        "UPDATE conversation_turn_channel_reads SET refused = $1 WHERE refused IS DISTINCT FROM 'channel_off'",
        [why],
      );
      expect(await drafts()).toEqual([null]);
    }
  });

  test("a DM's answer made from a channel is its person's next turn's too: the console showed it", async () => {
    const dmKey = {
      kind: "dm" as const,
      workspaceId,
      agentId,
      personUserId: personId,
    };
    const dm = (await store().findOrCreateConversation(dmKey)).id;
    const topic = (
      await store().findOrCreateThreadTopic(dm, {
        teamId: TEAM,
        channelId: "D0MINE",
        threadTs: ts(),
      })
    ).id;
    const turnId = await answered({
      answer: "from a channel",
      conversation: dm,
      topic,
    });
    await readChannel(turnId, OTHER_CHANNEL);
    expect(await answersIn(topic, dmKey)).toEqual(["from a channel"]);
  });

  test("a summary made while the channel was internal is in no turn once the channel is shared, invited or not known, and is there again when it is internal; the topic goes on all the while", async () => {
    const { post } = await bound();
    const heard = (set: string) =>
      client.query(`UPDATE surface_bindings SET ${set}`);
    const written = await createPostgresChannelSummaryStore(db).append({
      place: { workspaceId, teamId: TEAM, channelId: CHANNEL },
      agentId,
      expectedVersion: 0,
      lines: [{ text: "the summary", sources: [placeSource(place(ts()))] }],
    });
    expect(written.outcome).toBe("written");
    const answer = "the deploy is at five";
    await post(await answered({ answer }), "conversation_reply", answer);

    const readIn = async (said: SlackChannelSharing | null) => {
      const assembled = await contexts(said).assemble(ref(), asked);
      return "text" in assembled
        ? assembled.text.split("\n").filter((line) => line.startsWith("| "))
        : assembled.outcome;
    };
    const without = ["| [your earlier answer] the deploy is at five"];
    const withSummary = ["| [channel summary] the summary", ...without];
    // What the binding heard just now stands; Slack is not asked.
    expect(await readIn("external")).toEqual(withSummary);
    await heard("external_shared = true");
    expect(await readIn("internal")).toEqual(without);
    // Heard long ago, it is Slack's word that counts.
    await heard(
      "external_shared = false, external_shared_at = now() - interval '1 hour'",
    );
    expect(await readIn("external")).toEqual(without);
    expect(await readIn(null)).toEqual(without);
    expect(await readIn("internal")).toEqual(withSummary);
    // Nor is a binding since taken back one to go by.
    await heard("status = 'revoked', revoked_at = now()");
    expect(await readIn("internal")).toEqual(without);
    await heard("status = 'ready', revoked_at = NULL");
    expect(await readIn("internal")).toEqual(withSummary);
    // An install that is not verified holds no binding to go by.
    await client.query(
      "UPDATE slack_installations SET status = 'pending', verified_at = NULL",
    );
    expect(await readIn("internal")).toEqual(without);
  });

  test("knows the agent's conversation by its id, and no other agent's", async () => {
    expect(await source().conversationOf(ref())).toEqual(channelKey());
    expect(
      await source().conversationOf({ ...ref(), agentId: randomUUID() }),
    ).toBeNull();
    expect(
      await source().conversationOf({
        ...ref(),
        conversationId: randomUUID() as ConversationId,
      }),
    ).toBeNull();
  });

  /** Hands the topic's next turn out to its one runtime, a minute after the last. */
  function served() {
    let clock = 0;
    // The turns are not rows here: the one served last is the topic's last.
    let last: ConversationTurnId | null = null;
    const checks = createTopicSessionChecks({
      progress: async () => ({ threadOnly: false, unseen: [] }),
      outsidersRead: async () => false,
      contexts: contexts(),
      turns: {
        async previousTurn() {
          return last === null
            ? null
            : {
                turnId: last,
                ended: true,
                sources: [],
                overflow: false,
                readInternal: false,
                toldNotes: true,
                toldWork: false,
              };
        },
      },
      instructions: () => Promise.resolve(""),
      now: () => clock,
    });
    const turnOf = (text: string) =>
      conversationRuntimeTurnSchema.parse({
        turn_id: randomUUID(),
        lease_id: randomUUID(),
        lease_expires_at: new Date().toISOString(),
        scope: {
          workspace_id: workspaceId,
          agent_id: agentId,
          conversation_id: conversationId,
          topic_id: topicId,
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
        },
        call: { max_tokens: 1_024 },
        input: { id: randomUUID(), text },
        fresh_input: { id: randomUUID(), text },
      });
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    return async (text: string) => {
      clock += 60_000;
      const turn = turnOf(text);
      const out = await checks.handOut(turn, runtimeId, true);
      checks.ended(turn.turn_id, true);
      last = turn.turn_id;
      return out;
    };
  }

  test("a live session that read a message deleted since is dropped, and the next turn's context lacks it", async () => {
    await bound();
    const read = ts();
    await answered({ answer: "about the message", read });
    const serve = served();
    const first = await serve("one");
    expect(first.topic_session).toBe("drop");
    expect(first.fresh_input.text).toContain("about the message");
    expect((await serve("two")).topic_session).toBe("keep");

    await markDeleted(read);
    const after = await serve("three");
    expect(after.topic_session).toBe("drop");
    expect(after.fresh_input.text).toBe("[now] three");
  });

  test("a live session starts over when an answer or a proposal's card of its conversation is removed, and goes on when another post of the agent's is", async () => {
    const { post } = await bound();
    const reply = await post(
      await answered({ answer: "an answer" }),
      "conversation_reply",
      "an answer",
    );
    // Its tools read the whole conversation's turns, not its topic's alone.
    const card = await post(
      await answered({
        answer: "a card",
        topic: await topicOf(conversationId),
      }),
      "task_proposal",
      "a card",
    );
    const status = await post(null, "progress", "Working");
    // Lines on how a turn goes are tied to it as its answer is.
    const notice = await post(
      await answered({ answer: "still up" }),
      "conversation_reply",
      "Trying again",
      "sent",
      `mention_retrying:${randomUUID()}`,
    );
    const gaveUp = await post(
      await answered({ answer: "", state: "no_decision" }),
      "conversation_reply",
      "I could not answer",
    );
    const other = (
      await store().findOrCreateConversation({
        kind: "dm",
        workspaceId,
        agentId,
        personUserId: otherPersonId,
      })
    ).id;
    const elsewhere = await post(
      await answered({
        answer: "told to someone else",
        conversation: other,
        topic: await topicOf(other),
      }),
      "conversation_reply",
      "told to someone else",
    );
    const serve = served();
    const next = async () => (await serve("next")).topic_session;
    expect([await next(), await next()]).toEqual(["drop", "keep"]);
    const marks = createPostgresSlackSourceMarkStore(db);
    for (const [at, first] of [
      [status, "keep"],
      [notice, "keep"],
      [gaveUp, "keep"],
      [elsewhere, "keep"],
      [card, "drop"],
      [reply, "drop"],
    ] as const) {
      await marks.markDeleted({ workspaceId, ...place(at), at: new Date() });
      expect([await next(), await next()]).toEqual([first, "keep"]);
    }
  });
});
