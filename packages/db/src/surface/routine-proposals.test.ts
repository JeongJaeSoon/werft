import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_DECISION_VALUES,
  type ConversationTurnId,
  type RoutineSchedule,
  type RoutineTimeZone,
} from "@werft-ai/contracts";
import type {
  ConversationRoutineDraft,
  SurfaceRoutineProposalCard,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineProposalStarts } from "../routines/routine-proposal-starts.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import {
  createPostgresConversationRoutineProposals,
  createPostgresRoutineProposalMessages,
  routineProposalDedupeKey,
} from "./routine-proposals.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// A person's turn's "propose_routine" decision opens its proposal and posts
// its draft card with the [Start] in the topic's thread, together, once; or
// leaves on the turn why nothing was said.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const SLACK_APP = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const PERSON = crypto.randomUUID();
const TEAM = "T0ACME";
const ROOM = "C0ROOM1";
const WORDS = "Here is the routine you asked for.";
// 12:00 in Seoul.
const NOW = Date.parse("2026-12-17T03:00:00.000Z");
const DRAFT: ConversationRoutineDraft = {
  name: "Nightly report",
  instructions: "Sum up the day's failed builds.",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
  runTokenMax: 50_000,
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', $3)",
    [INSTALL, WORKSPACE, TEAM],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0APP', 'client', $3)",
    [SLACK_APP, WORKSPACE, AGENT],
  );
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'notes', 'Notes Agent', $3)",
    ),
    [AGENT, WORKSPACE, crypto.randomUUID()],
  );
  await client.query(
    "INSERT INTO users (id, email, display_name, locale) VALUES ($1, 'ada@example.com', 'Ada  Lovelace', 'ko')",
    [PERSON],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
    [WORKSPACE, PERSON],
  );
  await client.query(
    "INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id) VALUES ($1, $2, $3, 'channel', $4, $5)",
    [CONVERSATION, WORKSPACE, AGENT, TEAM, ROOM],
  );
}, 60_000);

afterAll(() => client.close());

let count = 0;
const ts = () => {
  count += 1;
  return `1765900000.${String(count).padStart(6, "0")}`;
};

/** A topic of the conversation in `threadTs`; none placed for null. */
async function topicOf(threadTs: string | null) {
  const topic = crypto.randomUUID();
  await client.query(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
    threadTs === null
      ? [topic, WORKSPACE, AGENT, CONVERSATION, null, null, null]
      : [topic, WORKSPACE, AGENT, CONVERSATION, TEAM, ROOM, threadTs],
  );
  return topic;
}

/**
 * The person's mention turn in `topic`, ended as given, asked in the post
 * `askedTs` (none for null).
 */
async function turnOf(input: {
  topic: string;
  askedTs: string | null;
  decision?: "propose_routine" | "reply";
  draft?: ConversationRoutineDraft;
  installation?: string;
}): Promise<ConversationTurnId> {
  const turn = crypto.randomUUID() as ConversationTurnId;
  const decision = input.decision ?? "propose_routine";
  const drafts = decision === "propose_routine";
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, routine_draft, sources, slack_installation_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $6, $7, 'asked for it', $8, $9::jsonb, $10::jsonb, $11, now())`,
    [
      turn,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      input.topic,
      PERSON,
      decision,
      WORDS,
      drafts ? JSON.stringify(input.draft ?? DRAFT) : null,
      JSON.stringify({
        direct:
          input.askedTs === null
            ? []
            : [{ team_id: TEAM, channel_id: ROOM, ts: input.askedTs }],
        inherited: [],
      }),
      input.installation ?? INSTALL,
    ],
  );
  if (input.askedTs !== null) {
    await client.query(
      "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
      [WORKSPACE, AGENT, TEAM, ROOM, input.askedTs, turn],
    );
  }
  return turn;
}

// Not the default: the proposal stays open as long as the installation says.
const OPEN_MS = 2 * 60 * 60 * 1000;
const routines = () =>
  createPostgresConversationRoutineProposals(db, {
    openForMs: async () => OPEN_MS,
    now: () => NOW,
  });

const effectOf = async (turnId: string) =>
  (
    await client.query<{ task_effect: string | null }>(
      "SELECT task_effect FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0]?.task_effect;

const proposalsOf = async (turnId: string) =>
  (
    await client.query<{
      id: string;
      state: string;
      installation_id: string;
      channel_id: string;
      thread_ts: string | null;
      draft: unknown;
      open_ms: number;
      opened_at: Date;
    }>(
      "SELECT id, state, installation_id, channel_id, thread_ts, draft, (extract(epoch FROM expires_at - opened_at) * 1000)::float8 AS open_ms, opened_at FROM routine_proposals WHERE turn_id = $1",
      [turnId],
    )
  ).rows;

const cardsOf = async (turnId: string) =>
  (
    await client.query<{
      kind: string;
      channel_id: string;
      thread_ts: string;
      body: Record<string, unknown>;
      dedupe_key: string;
      sources: unknown;
    }>(
      "SELECT kind, channel_id, thread_ts, body, dedupe_key, sources FROM slack_outbox WHERE conversation_turn_id = $1",
      [turnId],
    )
  ).rows;

describe("a person's propose_routine decision, as its effect runs", () => {
  test("asked at the top of a channel: one proposal and one card in the topic's thread, its runs each under a new notice", async () => {
    const asked = ts();
    const turn = await turnOf({ topic: await topicOf(asked), askedTs: asked });
    expect(await routines().propose(turn)).toBe("proposed");
    expect(await effectOf(turn)).toBe("proposed");
    const [proposal, ...more] = await proposalsOf(turn);
    expect(more).toEqual([]);
    expect(proposal).toMatchObject({
      state: "open",
      installation_id: INSTALL,
      channel_id: ROOM,
      thread_ts: null,
      draft: DRAFT,
      open_ms: OPEN_MS,
    });
    expect(proposal?.opened_at.getTime()).toBe(NOW);
    expect(await cardsOf(turn)).toEqual([
      {
        kind: "routine_proposal",
        channel_id: ROOM,
        thread_ts: asked,
        body: {
          text: WORDS,
          // The words Werft adds in the asker's language, its AI line
          // naming them.
          // As the words read, not as the asker's Werft does.
          locale: "en",
          requested_by: "Ada Lovelace",
          routine_proposal: {
            id: proposal?.id,
            name: DRAFT.name,
            instructions: DRAFT.instructions,
            schedule: DRAFT.schedule,
            time_zone: DRAFT.timeZone,
            // Today's 09:00 in Seoul is past: tomorrow's.
            next_run_at: "2026-12-18T00:00:00.000Z",
            thread_ts: null,
            on_count: 1,
            runs_within_day: 1,
            run_token_max: DRAFT.runTokenMax,
          },
        },
        dedupe_key: routineProposalDedupeKey(turn),
        sources: {
          direct: [{ team_id: TEAM, channel_id: ROOM, ts: asked }],
          inherited: [],
        },
      },
    ]);
  });

  test("asked inside a thread: its runs go on in that thread", async () => {
    const root = ts();
    const asked = ts();
    const turn = await turnOf({ topic: await topicOf(root), askedTs: asked });
    expect(await routines().propose(turn)).toBe("proposed");
    expect((await proposalsOf(turn))[0]?.thread_ts).toBe(root);
    const [card] = await cardsOf(turn);
    expect(card?.thread_ts).toBe(root);
    expect(card?.body.routine_proposal).toMatchObject({ thread_ts: root });
  });

  test("one that runs once answers in the thread it was asked in, asked at the top of the channel too", async () => {
    const asked = ts();
    const turn = await turnOf({
      topic: await topicOf(asked),
      askedTs: asked,
      draft: {
        ...DRAFT,
        schedule: { kind: "once", date: "2026-12-18", time: "10:00" },
      },
    });
    expect(await routines().propose(turn)).toBe("proposed");
    expect((await proposalsOf(turn))[0]?.thread_ts).toBe(asked);
    expect((await cardsOf(turn))[0]?.body.routine_proposal).toMatchObject({
      thread_ts: asked,
    });
  });

  test("asked at the top of a channel and then answered in its thread, it is asked where the request was", async () => {
    const root = ts();
    const answered = ts();
    const turn = await turnOf({
      topic: await topicOf(root),
      askedTs: answered,
    });
    await client.query(
      "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
      [turn, JSON.stringify({ slackUserId: "U1", firstAskedTs: root })],
    );
    expect(await routines().propose(turn)).toBe("proposed");
    expect((await proposalsOf(turn))[0]?.thread_ts).toBeNull();
  });

  test.each([
    ["thread", "at the top of the channel", true],
    ["thread", "inside a thread", false],
    ["channel", "at the top of the channel", true],
    ["channel", "inside a thread", false],
  ] as const)(
    "results said to go to the %s go there, asked %s: the card and the proposal alike",
    async (resultsIn, _, atTop) => {
      const root = ts();
      const turn = await turnOf({
        topic: await topicOf(root),
        askedTs: atTop ? root : ts(),
        draft: { ...DRAFT, resultsIn },
      });
      expect(await routines().propose(turn)).toBe("proposed");
      const place = resultsIn === "thread" ? root : null;
      expect((await proposalsOf(turn))[0]?.thread_ts).toBe(place);
      expect((await cardsOf(turn))[0]?.body.routine_proposal).toMatchObject({
        thread_ts: place,
      });
    },
  );

  test("where a turn was asked, as its tools are told, is where its card goes", async () => {
    const tools = createPostgresConversationReadToolStore(db);
    const root = ts();
    const topic = await topicOf(root);
    const top = await turnOf({ topic, askedTs: root });
    const inside = await turnOf({ topic, askedTs: ts() });
    const answer = await turnOf({ topic, askedTs: ts() });
    await client.query(
      "UPDATE conversation_turns SET slack_subject = $2::jsonb WHERE id = $1",
      [answer, JSON.stringify({ slackUserId: "U1", firstAskedTs: root })],
    );
    for (const [turn, atTop] of [
      [top, true],
      [inside, false],
      [answer, true],
    ] as const) {
      expect(await tools.askedAtTop(turn)).toBe(atTop);
      expect(await routines().propose(turn)).toBe("proposed");
      expect((await proposalsOf(turn))[0]?.thread_ts).toBe(atTop ? null : root);
    }
  });

  test("a look-around asked inside a thread proposes in the channel, and its card names its places without their ids", async () => {
    const root = ts();
    const draft: ConversationRoutineDraft = {
      ...DRAFT,
      sources: [
        {
          kind: "issues",
          repositoryId: "r1",
          name: "acme/app",
          unread: { lacks: ["Issues"] },
        },
        {
          kind: "connector",
          serverId: crypto.randomUUID(),
          name: "tracker",
        },
        { kind: "past_tasks" },
      ],
    };
    const turn = await turnOf({
      topic: await topicOf(root),
      askedTs: ts(),
      draft,
    });
    expect(await routines().propose(turn)).toBe("proposed");
    expect(await proposalsOf(turn)).toMatchObject([{ thread_ts: null, draft }]);
    const [card] = await cardsOf(turn);
    // The card itself still answers in the thread.
    expect(card?.thread_ts).toBe(root);
    const shown = card?.body.routine_proposal as SurfaceRoutineProposalCard;
    expect(shown.thread_ts).toBeNull();
    expect(shown.sources).toEqual([
      { kind: "issues", name: "acme/app", unread: { lacks: ["Issues"] } },
      { kind: "connector", name: "tracker" },
      { kind: "past_tasks" },
    ]);
  });

  test("[보안] a card says of the channels it was asked to watch that its own is private only once this app's channel is, and of another its name alone", async () => {
    const draft = {
      ...DRAFT,
      sources: [],
      askedChannels: [null, "#releases"],
    };
    const shownIn = async (kind: string | null) => {
      if (kind !== null) {
        await client.query("DELETE FROM surface_bindings");
        await client.query(
          "INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, mode, ceiling_actions, ceiling_disclosure) VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', '{}', 'summary')",
          [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL, ROOM, kind],
        );
      }
      const turn = await turnOf({
        topic: await topicOf(ts()),
        askedTs: ts(),
        draft,
      });
      expect(await routines().propose(turn)).toBe("proposed");
      const [card] = await cardsOf(turn);
      return card?.body.routine_proposal as SurfaceRoutineProposalCard;
    };
    expect(await shownIn(null)).toMatchObject({
      sources: [],
      asked_channels: [{ here: "public" }, { name: "releases" }],
    });
    expect((await shownIn("public_channel")).asked_channels).toEqual([
      { here: "public" },
      { name: "releases" },
    ]);
    expect((await shownIn("private_channel")).asked_channels).toEqual([
      { here: "private" },
      { name: "releases" },
    ]);
    await client.query("DELETE FROM surface_bindings");
  });

  test("the card and the proposal are the draft the decision recorded, as it is", async () => {
    const asked = ts();
    const draft: ConversationRoutineDraft = {
      name: "Weekly digest",
      instructions: "List what merged this week.",
      schedule: { kind: "weekly", days: [5], time: "17:30" },
      timeZone: "America/New_York",
      runTokenMax: null,
    };
    const turn = await turnOf({
      topic: await topicOf(asked),
      askedTs: asked,
      draft,
    });
    expect(await routines().propose(turn)).toBe("proposed");
    expect((await proposalsOf(turn))[0]?.draft).toEqual(draft);
    expect((await cardsOf(turn))[0]?.body.routine_proposal).toMatchObject({
      name: draft.name,
      instructions: draft.instructions,
      schedule: draft.schedule,
      time_zone: draft.timeZone,
      // Friday 17:30 in New York.
      next_run_at: "2026-12-18T22:30:00.000Z",
      run_token_max: null,
    });
  });

  test("counts the agent's routines that are on with this one", async () => {
    await client.query(
      `INSERT INTO routines (id, workspace_id, agent_id, name, instructions, schedule, time_zone, installation_id, channel_id, state, next_run_at)
       VALUES ($1, $2, $3, 'Standup', 'Ask for updates.', '{"kind":"daily","time":"13:00"}'::jsonb, 'Asia/Seoul', $4, $5, 'on', now())`,
      [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL, ROOM],
    );
    try {
      const asked = ts();
      const turn = await turnOf({
        topic: await topicOf(asked),
        askedTs: asked,
      });
      expect(await routines().propose(turn)).toBe("proposed");
      expect((await cardsOf(turn))[0]?.body.routine_proposal).toMatchObject({
        on_count: 2,
        runs_within_day: 2,
      });
    } finally {
      await client.query("DELETE FROM routines WHERE agent_id = $1", [AGENT]);
    }
  });

  test("run again, it opens and posts nothing more", async () => {
    const asked = ts();
    const turn = await turnOf({ topic: await topicOf(asked), askedTs: asked });
    expect(await routines().propose(turn)).toBe("proposed");
    expect(await routines().propose(turn)).toBe("none");
    expect(await proposalsOf(turn)).toHaveLength(1);
    expect(await cardsOf(turn)).toHaveLength(1);
  });

  test("a topic with no Slack thread, or a turn with no mention, says nothing and keeps why", async () => {
    for (const turn of [
      await turnOf({ topic: await topicOf(null), askedTs: ts() }),
      await turnOf({ topic: await topicOf(ts()), askedTs: null }),
    ]) {
      expect(await routines().propose(turn)).toBe("no_thread");
      expect(await effectOf(turn)).toBe("no_thread");
      expect(await proposalsOf(turn)).toEqual([]);
      expect(await cardsOf(turn)).toEqual([]);
    }
  });

  test("an installation whose app is none of this agent's says nothing and keeps why", async () => {
    const orphan = crypto.randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ORPHAN', $3)",
      [orphan, WORKSPACE, TEAM],
    );
    const asked = ts();
    const turn = await turnOf({
      topic: await topicOf(asked),
      askedTs: asked,
      installation: orphan,
    });
    expect(await routines().propose(turn)).toBe("no_thread");
    expect(await effectOf(turn)).toBe("no_thread");
    expect(await proposalsOf(turn)).toEqual([]);
    expect(await cardsOf(turn)).toEqual([]);
  });

  test("a once whose time passed before the card went up says nothing and keeps why", async () => {
    const asked = ts();
    const turn = await turnOf({
      topic: await topicOf(asked),
      askedTs: asked,
      draft: {
        ...DRAFT,
        schedule: { kind: "once", date: "2026-12-17", time: "09:00" },
      },
    });
    expect(await routines().propose(turn)).toBe("no_run_left");
    expect(await effectOf(turn)).toBe("no_run_left");
    expect(await proposalsOf(turn)).toEqual([]);
    expect(await cardsOf(turn)).toEqual([]);
  });

  test("a thread muted while the turn ran gets no draft card and keeps why", async () => {
    const asked = ts();
    const turn = await turnOf({ topic: await topicOf(asked), askedTs: asked });
    await client.query(
      "UPDATE conversation_topics SET muted_at = now() WHERE slack_thread_ts = $1",
      [asked],
    );
    expect(await routines().propose(turn)).toBe("muted");
    expect(await effectOf(turn)).toBe("muted");
    expect(await proposalsOf(turn)).toEqual([]);
    expect(await cardsOf(turn)).toEqual([]);
  });

  test("a turn of another decision is none of its business", async () => {
    const asked = ts();
    const turn = await turnOf({
      topic: await topicOf(asked),
      askedTs: asked,
      decision: "reply",
    });
    expect(await routines().propose(turn)).toBe("none");
    expect(await effectOf(turn)).toBe(null);
  });
});

describe("conversation_turns' routine draft check", () => {
  const insert = (decision: string, draft: unknown, effect?: string) =>
    client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, origin, state, requester_kind, requester_id, decision, routine_draft, task_effect, ended_at)
       VALUES ($1, $2, $3, $4, 'm2', 'decided', 'user', $5, $6, $7::jsonb, $8, now())`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        AGENT,
        CONVERSATION,
        PERSON,
        decision,
        draft === null ? null : JSON.stringify(draft),
        effect ?? null,
      ],
    );

  test("a propose_routine turn always keeps its draft", async () => {
    await insert("propose_routine", DRAFT);
    await expect(insert("propose_routine", null)).rejects.toThrow(
      "conversation_turns_routine_check",
    );
  });

  test("no other decision keeps one", async () => {
    for (const decision of CONVERSATION_TURN_DECISION_VALUES) {
      if (decision === "propose_routine") continue;
      await insert(decision, null);
      await expect(insert(decision, DRAFT)).rejects.toThrow(
        "conversation_turns_routine_check",
      );
    }
  });

  test("its effects are its own, and a task proposal's are not", async () => {
    for (const effect of ["proposed", "no_run_left", "no_thread"]) {
      await insert("propose_routine", DRAFT, effect);
    }
    for (const effect of ["open_proposal", "rollout_not_on", "opened"]) {
      await expect(insert("propose_routine", DRAFT, effect)).rejects.toThrow(
        "conversation_turns_task_check",
      );
    }
    await expect(insert("propose_task", null, "no_run_left")).rejects.toThrow(
      "conversation_turns_task_check",
    );
  });
});

describe("a routine draft's proposal, as its [Start] and its time move it", () => {
  const starts = () => createPostgresRoutineProposalStarts(db);
  const messages = () => createPostgresRoutineProposalMessages(db);
  const cards = () => {
    const store = createPostgresSlackOutboxStore(db).cards;
    if (store === undefined) throw new Error("no card store");
    return store;
  };
  const NEXT = Date.parse("2026-12-18T00:00:00.000Z");
  // The draft's, as the press reads it again.
  const read = {
    schedule: DRAFT.schedule as RoutineSchedule,
    timeZone: DRAFT.timeZone as RoutineTimeZone,
  };

  /**
   * A draft's proposal, open for an hour on the database's clock, its card
   * posted unless told; asked in a thread of its own unless `inThread`.
   */
  async function proposed(
    input: {
      posted?: boolean;
      inThread?: boolean;
      draft?: ConversationRoutineDraft;
    } = {},
  ) {
    const asked = ts();
    const thread = input.inThread ? ts() : asked;
    const turn = await turnOf({
      topic: await topicOf(thread),
      askedTs: asked,
      ...(input.draft ? { draft: input.draft } : {}),
    });
    expect(await routines().propose(turn)).toBe("proposed");
    await client.query(
      "UPDATE routine_proposals SET opened_at = now() - interval '1 minute', expires_at = now() + interval '1 hour' WHERE turn_id = $1",
      [turn],
    );
    if (input.posted ?? true) {
      await client.query(
        "UPDATE slack_outbox SET status = 'sent', slack_ts = $2 WHERE conversation_turn_id = $1",
        [turn, ts()],
      );
    }
    const [row] = await proposalsOf(turn);
    if (row === undefined) throw new Error("no proposal");
    return { turn, id: row.id, thread };
  }

  const pastExpiry = (proposalId: string) =>
    client.query(
      "UPDATE routine_proposals SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE id = $1",
      [proposalId],
    );

  const start = (proposalId: string, teamChangedAt: string | null = null) =>
    starts().start({
      workspaceId: WORKSPACE,
      proposalId,
      createdByUserId: PERSON,
      hiddenFromWriter: false,
      nameHiddenFromWriter: false,
      teamChangedAt,
      schedule: read.schedule,
      timeZone: read.timeZone,
      nextRunAt: NEXT,
      audit: {
        principal: { ownerId: WORKSPACE },
        receiptId: crypto.randomUUID(),
      },
    });

  const routinesMadeBy = async (proposalId: string) =>
    (
      await client.query<{
        id: string;
        created_by_user_id: string;
        name: string;
        instructions: string;
        schedule: unknown;
        time_zone: string;
        installation_id: string;
        channel_id: string;
        thread_ts: string | null;
        run_token_max: string | number | null;
        state: string;
        next_run_at: Date;
      }>(
        "SELECT r.* FROM routines r JOIN routine_proposals p ON p.routine_id = r.id WHERE p.id = $1",
        [proposalId],
      )
    ).rows;

  const stateOf = async (proposalId: string) =>
    (
      await client.query<{
        state: string;
        started_by_user_id: string | null;
        routine_id: string | null;
      }>(
        "SELECT state, started_by_user_id, routine_id FROM routine_proposals WHERE id = $1",
        [proposalId],
      )
    ).rows[0];

  const routineCount = async () =>
    Number(
      (
        await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM routines WHERE workspace_id = $1",
          [WORKSPACE],
        )
      ).rows[0]?.n,
    );

  test("a press reads the draft, the card's channel and the thread it was posted in", async () => {
    const { id, thread } = await proposed();
    expect(await starts().startable(WORKSPACE, id)).toMatchObject({
      id,
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: ROOM,
      cardThreadTs: thread,
      draft: DRAFT,
    });
    expect(await starts().startable(crypto.randomUUID(), id)).toBeNull();
  });

  test("turned on before its time: its routine is the draft as asked, its presser its maker, with its receipt", async () => {
    const { id } = await proposed();
    expect(await start(id)).toBe("started");
    const [routine, ...more] = await routinesMadeBy(id);
    expect(more).toEqual([]);
    expect(routine).toMatchObject({
      created_by_user_id: PERSON,
      name: DRAFT.name,
      instructions: DRAFT.instructions,
      schedule: DRAFT.schedule,
      time_zone: DRAFT.timeZone,
      installation_id: INSTALL,
      channel_id: ROOM,
      // Asked at the top of the channel: a new thread each run.
      thread_ts: null,
      state: "on",
    });
    expect(Number(routine?.run_token_max)).toBe(50_000);
    expect(routine?.next_run_at.toISOString()).toBe(
      new Date(NEXT).toISOString(),
    );
    expect(await stateOf(id)).toEqual({
      state: "started",
      started_by_user_id: PERSON,
      routine_id: routine?.id ?? "",
    });
    const receipts = await client.query<{ operation: string; result: unknown }>(
      "SELECT operation, result FROM receipts WHERE target_ref->'resource'->>'id' = $1",
      [routine?.id],
    );
    expect(receipts.rows).toEqual([
      {
        operation: "create_routine",
        result: {
          routine_id: routine?.id,
          name: DRAFT.name,
          schedule_kind: "daily",
          time_zone: "Asia/Seoul",
          channel_id: ROOM,
          thread_ts: null,
          run_token_max: 50_000,
          routine_proposal_id: id,
        },
      },
    ]);
  });

  test("one asked of posts a search found names their channels and day on its card, and keeps them on its routine", async () => {
    const found = {
      history: [],
      search: [{ id: "C0PRODUCT", name: "product" }],
      found_at: "2026-12-03T04:12:00.000Z",
    };
    const asked = ts();
    const turn = await turnOf({ topic: await topicOf(asked), askedTs: asked });
    // A read of another channel is no search, and one refused found nothing.
    await client.query(
      `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
         channel_id, channel_name, method, since, until, posts, refused, read_at)
       VALUES ($1, $2, 'C0PRODUCT', 'product', 'search', null, null, 3, null, $3),
         ($1, $2, 'C0READ', 'read', 'history', $3, $3, 4, null, $3),
         ($1, $2, 'C0OFF', 'off', 'search', null, null, 0, 'channel_off', $3)`,
      [turn, TEAM, found.found_at],
    );
    expect(await routines().propose(turn)).toBe("proposed");
    expect((await cardsOf(turn))[0]?.body.routine_proposal).toMatchObject({
      found_by_search: found,
    });
    await client.query(
      "UPDATE routine_proposals SET opened_at = now() - interval '1 minute', expires_at = now() + interval '1 hour' WHERE turn_id = $1",
      [turn],
    );
    const [proposal] = await proposalsOf(turn);
    expect(await start(proposal?.id ?? "")).toBe("started");
    expect(await routinesMadeBy(proposal?.id ?? "")).toMatchObject([
      { found_by_search: found },
    ]);
  });

  test("one asked for in a later turn of a conversation that searched says so, and one of another conversation nothing", async () => {
    const asked = ts();
    const topic = await topicOf(asked);
    const searched = async (id: string, name: string, at: string) => {
      const turn = await turnOf({ topic, askedTs: null, decision: "reply" });
      await client.query(
        `INSERT INTO conversation_turn_channel_reads (turn_id, team_id,
           channel_id, channel_name, method, posts, read_at)
         VALUES ($1, $2, $3, $4, 'search', 3, $5)`,
        [turn, TEAM, id, name, at],
      );
      return turn;
    };
    const cardOf = async (turn: ConversationTurnId) => {
      expect(await routines().propose(turn)).toBe("proposed");
      return (await cardsOf(turn))[0]?.body.routine_proposal;
    };
    const before = await turnOf({ topic, askedTs: asked });
    await searched("C0PRODUCT", "product", "2026-12-03T04:12:00Z");
    await searched("C0NEWS", "news", "2026-12-04T04:12:00Z");
    const after = await turnOf({ topic, askedTs: ts() });
    // Turns made within the same millisecond have no order of their own.
    for (const [turn, minutes] of [
      [before, -1],
      [after, 1],
    ] as const) {
      await client.query(
        "UPDATE conversation_turns SET created_at = created_at + $2::int * interval '1 minute' WHERE id = $1",
        [turn, minutes],
      );
    }
    expect(await cardOf(after)).toMatchObject({
      found_by_search: {
        history: [],
        search: expect.arrayContaining([
          { id: "C0PRODUCT", name: "product" },
          { id: "C0NEWS", name: "news" },
        ]),
        found_at: "2026-12-03T04:12:00.000Z",
        in_conversation: true,
      },
    });
    expect(await cardOf(before)).not.toHaveProperty("found_by_search");
    const other = ts();
    expect(
      await cardOf(
        await turnOf({ topic: await topicOf(other), askedTs: other }),
      ),
    ).not.toHaveProperty("found_by_search");
  });

  test("a draft's name with a line break is one line in its routine, as a name made through the API is", async () => {
    const { id } = await proposed({
      draft: { ...DRAFT, name: "  Nightly\n report\t " },
    });
    expect(await start(id)).toBe("started");
    expect((await routinesMadeBy(id))[0]?.name).toBe("Nightly report");
  });

  test("[보안] a press judged before the agent's managing team changed turns nothing on and leaves it open; judged after, it starts", async () => {
    const { id } = await proposed();
    const before = await routineCount();
    await client.query(
      `INSERT INTO agent_team_changes (agent_id, workspace_id, from_team_id, to_team_id, changed_at)
       SELECT id, workspace_id, managing_team_id, managing_team_id, now() FROM agents WHERE id = $1`,
      [AGENT],
    );
    try {
      expect(await start(id, null)).toBe("team_changed");
      expect(await routineCount()).toBe(before);
      expect((await stateOf(id))?.state).toBe("open");
      const judged = await starts().startable(WORKSPACE, id);
      expect(judged?.teamChangedAt).toEqual(expect.any(String));
      expect(await start(id, judged?.teamChangedAt)).toBe("started");
    } finally {
      await client.query("DELETE FROM agent_team_changes");
    }
  });

  test("[보안] a press by a person whose account is off by the save turns nothing on and leaves it open; on again, it starts", async () => {
    const { id } = await proposed();
    const before = await routineCount();
    await client.query("UPDATE users SET disabled_at = now() WHERE id = $1", [
      PERSON,
    ]);
    try {
      expect(await start(id)).toBe("refused");
      expect(await routineCount()).toBe(before);
      expect((await stateOf(id))?.state).toBe("open");
    } finally {
      await client.query("UPDATE users SET disabled_at = NULL WHERE id = $1", [
        PERSON,
      ]);
    }
    expect(await start(id)).toBe("started");
  });

  test("[보안] keeps that its instructions hold what the presser was not shown", async () => {
    const { id } = await proposed();
    await starts().start({
      workspaceId: WORKSPACE,
      proposalId: id,
      createdByUserId: PERSON,
      hiddenFromWriter: true,
      nameHiddenFromWriter: false,
      teamChangedAt: null,
      schedule: read.schedule,
      timeZone: read.timeZone,
      nextRunAt: NEXT,
      audit: {
        principal: { ownerId: WORKSPACE },
        receiptId: crypto.randomUUID(),
      },
    });
    const { rows } = await client.query<{ hidden_from_writer: boolean }>(
      "SELECT r.hidden_from_writer FROM routines r JOIN routine_proposals p ON p.routine_id = r.id WHERE p.id = $1",
      [id],
    );
    expect(rows).toEqual([{ hidden_from_writer: true }]);
  });

  test("pressed for a workspace that is not the proposal's it finds none and turns nothing on", async () => {
    const { id } = await proposed();
    const before = await routineCount();
    await expect(
      starts().start({
        workspaceId: crypto.randomUUID(),
        proposalId: id,
        createdByUserId: PERSON,
        hiddenFromWriter: false,
        nameHiddenFromWriter: false,
        teamChangedAt: null,
        schedule: read.schedule,
        timeZone: read.timeZone,
        nextRunAt: NEXT,
        audit: {
          principal: { ownerId: WORKSPACE },
          receiptId: crypto.randomUUID(),
        },
      }),
    ).rejects.toThrow("proposal lost");
    expect(await routineCount()).toBe(before);
    expect((await stateOf(id))?.state).toBe("open");
  });

  test("asked inside a thread, its routine runs on in that thread", async () => {
    const { id, thread } = await proposed({ inThread: true });
    expect(await start(id)).toBe("started");
    expect((await routinesMadeBy(id))[0]?.thread_ts).toBe(thread);
  });

  test("pressed by two at once, or again, it makes one routine", async () => {
    const { id } = await proposed();
    const before = await routineCount();
    expect((await Promise.all([start(id), start(id)])).sort()).toEqual([
      "already_started",
      "started",
    ]);
    expect(await start(id)).toBe("already_started");
    expect(await routineCount()).toBe(before + 1);
  });

  test("pressed past its time it turns nothing on, and closes", async () => {
    const { id } = await proposed();
    await pastExpiry(id);
    const before = await routineCount();
    expect(await start(id)).toBe("expired");
    expect(await routineCount()).toBe(before);
    expect(await stateOf(id)).toEqual({
      state: "expired",
      started_by_user_id: null,
      routine_id: null,
    });
    expect(await start(id)).toBe("expired");
  });

  test("closed, it turns nothing on even with its time not yet past", async () => {
    const { id } = await proposed();
    await client.query(
      "UPDATE routine_proposals SET state = 'expired' WHERE id = $1",
      [id],
    );
    const before = await routineCount();
    expect(await start(id)).toBe("expired");
    expect(await routineCount()).toBe(before);
    expect((await stateOf(id))?.state).toBe("expired");
  });

  test("the pass closes the open ones past their time, earliest first; a dry run closes none, a started one stays", async () => {
    // The tests above left theirs open past their time (they opened at NOW).
    await starts().expireDue({ limit: 1000, dryRun: false });
    const later = await proposed();
    const earlier = await proposed();
    const started = await proposed();
    const open = await proposed();
    expect(await start(started.id)).toBe("started");
    for (const { id } of [later, earlier, started]) await pastExpiry(id);
    await client.query(
      "UPDATE routine_proposals SET expires_at = expires_at - interval '1 hour' WHERE id = $1",
      [earlier.id],
    );
    const dry = await starts().expireDue({ limit: 10, dryRun: true });
    expect(dry.expired.map((p) => p.turnId)).toEqual([
      earlier.turn,
      later.turn,
    ]);
    expect((await stateOf(earlier.id))?.state).toBe("open");
    const done = await starts().expireDue({ limit: 1, dryRun: false });
    expect(done.expired).toEqual([
      expect.objectContaining({
        proposalId: earlier.id,
        workspaceId: WORKSPACE,
        agentId: AGENT,
        turnId: earlier.turn,
      }),
    ]);
    expect(
      (await starts().expireDue({ limit: 10, dryRun: false })).expired,
    ).toHaveLength(1);
    expect(
      await Promise.all(
        [earlier, later, started, open].map(
          async ({ id }) => (await stateOf(id))?.state,
        ),
      ),
    ).toEqual(["expired", "expired", "started", "open"]);
  });

  test("its posted card is due to be drawn again once it expired or was turned on, naming who turned it on; an unsent one is not", async () => {
    const expiring = await proposed();
    const started = await proposed();
    const open = await proposed();
    const unsent = await proposed({ posted: false });
    const postOf = async (turn: string) =>
      (
        await client.query<{ settle_state: string | null }>(
          "SELECT settle_state FROM slack_outbox WHERE conversation_turn_id = $1",
          [turn],
        )
      ).rows[0]?.settle_state;
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, 'U0STARTER', 'slack_oidc', now()) ON CONFLICT DO NOTHING",
      [crypto.randomUUID(), WORKSPACE, PERSON, TEAM],
    );
    await pastExpiry(expiring.id);
    await starts().expireDue({ limit: 10, dryRun: false });
    expect(await start(started.id)).toBe("started");

    // The card pass finds an expired one by itself; a start marks its own.
    await cards().markDue();
    expect(await postOf(expiring.turn)).toBe("due");
    expect(await postOf(started.turn)).toBeNull();
    expect(await postOf(open.turn)).toBeNull();
    await messages().closeStarted({ turnId: started.turn, agentId: AGENT });
    expect(await postOf(started.turn)).toBe("due");
    await expect(
      messages().closeStarted({ turnId: unsent.turn, agentId: AGENT }),
    ).rejects.toThrow("not_posted");

    const claimed = await cards().claim({
      limit: 50,
      leaseMs: 60_000,
      graceMs: 30_000,
    });
    const claimOf = (turn: ConversationTurnId) => {
      const claim = claimed.find(
        (c) => c.dedupeKey === routineProposalDedupeKey(turn),
      );
      if (claim === undefined) throw new Error("not claimed");
      return claim;
    };
    expect(await cards().proposal(claimOf(expiring.turn))).toEqual({
      state: "expired",
      sessionId: null,
      starterSlackUserId: null,
    });
    expect(await cards().proposal(claimOf(started.turn))).toEqual({
      state: "started",
      sessionId: null,
      starterSlackUserId: "U0STARTER",
    });
    expect(claimOf(started.turn).body).toMatchObject({ text: WORDS });
  });
});
