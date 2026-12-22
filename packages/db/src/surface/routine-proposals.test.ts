import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_DECISION_VALUES,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import type { ConversationRoutineDraft } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import {
  createPostgresConversationRoutineProposals,
  routineProposalDedupeKey,
} from "./routine-proposals.ts";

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
          locale: "ko",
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
