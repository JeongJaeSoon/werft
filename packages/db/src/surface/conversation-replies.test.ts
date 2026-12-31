import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationInputId,
  type ConversationTurnId,
  TASK_PROPOSAL_OPEN_FOR_MS,
} from "@werft-ai/contracts";
import type { SurfaceOutboxEntry, SurfaceOutboxRow } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { insertHiddenConversation } from "../conversations/hidden-conversation-rows.ts";
import { turnAnswerTexts } from "../conversations/input-texts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { withAdminTeam } from "../testing/fixture-agent.ts";
import {
  NOTICE_LOCALE_CASES,
  seedCardRelease,
  seedRequester,
} from "../testing/notice-locale-cases.ts";
import { createPostgresConversationProposals } from "./conversation-proposals.ts";
import {
  conversationReplyDedupeKey,
  createPostgresConversationReplies,
} from "./conversation-replies.ts";
import { createPostgresConversationRoutineProposals } from "./routine-proposals.ts";
import { mirrorPosted } from "./slack-input-holds.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

// A turn's "reply" decision posts its answer in its topic's thread,
// as a row of no session, everything on it read from the server's records.

let client: PGlite;
let db: Database;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const INSTALL = crypto.randomUUID();
const SLACK_APP = crypto.randomUUID();
const PERSON = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TEAM = "T0ACME";
const ROOM = "C0ROOM1";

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
  // The channel hears every message: an agent's own proposal is posted.
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode, listen,
       ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'on', 'free',
       '{}', 'full', 'ready')`,
    [crypto.randomUUID(), WORKSPACE, AGENT, INSTALL, ROOM],
  );
}, 60_000);

afterAll(() => client.close());

let count = 0;
const nextTs = () => {
  count += 1;
  return `1700000000.${String(count).padStart(6, "0")}`;
};

/** A mention's turn, ended as given, in a topic whose thread is `threadTs`. */
async function turnOf(input: {
  threadTs: string | null;
  state?: "decided" | "no_decision" | "voided_by_delete";
  decision?: "reply" | "no_reply";
  answer?: string;
  requester?: string;
  source?: string;
  overflow?: boolean;
}): Promise<ConversationTurnId> {
  const topic = crypto.randomUUID();
  const turn = crypto.randomUUID() as ConversationTurnId;
  await client.query(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
    // A topic Slack has not placed holds none of its Slack columns.
    input.threadTs === null
      ? [topic, WORKSPACE, AGENT, CONVERSATION, null, null, null]
      : [topic, WORKSPACE, AGENT, CONVERSATION, TEAM, ROOM, input.threadTs],
  );
  const state = input.state ?? "decided";
  const decision = state === "decided" ? (input.decision ?? "reply") : null;
  const source = input.source ?? input.threadTs ?? nextTs();
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, sources, slack_installation_id, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', $6, 'user', $7, $8, $9, $10, $11, $12, now())`,
    [
      turn,
      WORKSPACE,
      AGENT,
      CONVERSATION,
      topic,
      state,
      input.requester ?? PERSON,
      decision,
      decision === null ? null : "asked",
      decision === "reply" ? (input.answer ?? "Here it is.") : null,
      JSON.stringify({
        direct: [{ team_id: TEAM, channel_id: ROOM, ts: source }],
        inherited: [],
        ...(input.overflow ? { overflow: true } : {}),
      }),
      INSTALL,
    ],
  );
  return turn;
}

const outbox = () => createPostgresSlackOutboxStore(db);
const routineProposals = () =>
  createPostgresConversationRoutineProposals(db, {
    openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
  });
const replies = () =>
  createPostgresConversationReplies(
    db,
    outbox(),
    createPostgresConversationProposals(db, {
      openForMs: async () => TASK_PROPOSAL_OPEN_FOR_MS,
    }),
    routineProposals(),
  );

const rowsOfTurn = async (turnId: string) =>
  (
    await client.query<{
      kind: string;
      channel_id: string;
      thread_ts: string;
      session_id: string | null;
      session_link_id: string | null;
      conversation_turn_id: string;
      body: { text: string; locale?: string; requested_by?: string };
      dedupe_key: string;
    }>("SELECT * FROM slack_outbox WHERE conversation_turn_id = $1", [turnId])
  ).rows;

describe("a conversation turn's reply decision", () => {
  test("in a thread `!mute` muted, its answer stays off Slack: no row; unmuted, it goes", async () => {
    const threadTs = nextTs();
    const turnId = await turnOf({ threadTs });
    await client.query(
      "UPDATE conversation_topics SET muted_at = now() WHERE slack_thread_ts = $1",
      [threadTs],
    );
    expect(await replies().post(turnId)).toBe("none");
    expect(await rowsOfTurn(turnId)).toEqual([]);
    await client.query(
      "UPDATE conversation_topics SET muted_at = NULL WHERE slack_thread_ts = $1",
      [threadTs],
    );
    expect(await replies().post(turnId)).toBe("enqueued");
    expect(await rowsOfTurn(turnId)).toHaveLength(1);
  });

  test("enqueues its answer once, in the topic's thread, as no session's row", async () => {
    const threadTs = nextTs();
    const turnId = await turnOf({ threadTs, answer: "The **plan** is set." });
    expect(await replies().post(turnId)).toBe("enqueued");
    // Run again (a pass that died after enqueueing): still one row.
    expect(await replies().post(turnId)).toBe("duplicate");
    const rows = await rowsOfTurn(turnId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "conversation_reply",
      channel_id: ROOM,
      thread_ts: threadTs,
      session_id: null,
      session_link_id: null,
      dedupe_key: conversationReplyDedupeKey(turnId),
      body: {
        text: "The **plan** is set.",
        locale: "ko",
        requested_by: "Ada Lovelace",
      },
    });
  });

  describe("that needs an answer to go on", () => {
    const QUESTION = "Which format should it be in?";
    const ASKER = "U0ASKER";
    /** The turn's row, as it is once `set` is on it. */
    const asked = async (set: string, answer = QUESTION) => {
      const turnId = await turnOf({ threadTs: nextTs(), answer });
      await client.query(
        `UPDATE conversation_turns SET ${set} WHERE id = '${turnId}'`,
      );
      return turnId;
    };
    const said = async (turnId: ConversationTurnId) => {
      expect(await replies().post(turnId)).toBe("enqueued");
      const [row] = await rowsOfTurn(turnId);
      const { text, mention_user_ids } = row?.body as {
        text: string;
        mention_user_ids?: string[];
      };
      return { text, calls: mention_user_ids };
    };
    const BY_MENTION = `slack_subject = '{"slackUserId": "${ASKER}"}'`;
    const NEEDS = "needs_answer = true";
    const CALLED = { text: `<@${ASKER}> ${QUESTION}`, calls: [ASKER] };
    const UNCALLED = { text: QUESTION, calls: undefined };
    // Not left for a later test's claim.
    afterEach(() => client.exec("DELETE FROM slack_outbox"));

    test("calls whoever asked in the thread, once, and its answer still counts as posted", async () => {
      const turnId = await asked(`${NEEDS}, ${BY_MENTION}`);
      expect(await said(turnId)).toEqual(CALLED);
      expect(await replies().post(turnId)).toBe("duplicate");
      await client.query(
        "UPDATE slack_outbox SET status = 'sent', slack_ts = '9.9' WHERE conversation_turn_id = $1",
        [turnId],
      );
      expect((await turnAnswerTexts(db, [turnId])).get(turnId)).toEqual({
        text: QUESTION,
        posted: true,
      });
    });

    test("calls them alone, whoever else its words name, and not twice", async () => {
      const others = "<@U0OTHER> or <!subteam^S0TEAM> may know. ";
      const byOthers = await asked(
        `${NEEDS}, ${BY_MENTION}`,
        `${others}${QUESTION}`,
      );
      expect(await said(byOthers)).toEqual({
        text: `<@${ASKER}> ${others}${QUESTION}`,
        calls: [ASKER],
      });
      const named = `<@${ASKER}>, which one?`;
      expect(await said(await asked(`${NEEDS}, ${BY_MENTION}`, named))).toEqual(
        { text: named, calls: [ASKER] },
      );
    });

    test("calls no one for an answer that needs none, or in a DM", async () => {
      expect(await said(await asked(BY_MENTION))).toEqual(UNCALLED);
      const dm = await asked(`${NEEDS}, ${BY_MENTION}`);
      await client.query(
        `UPDATE conversation_topics SET conversation_kind = 'dm'
         WHERE id = (SELECT topic_id FROM conversation_turns WHERE id = $1)`,
        [dm],
      );
      expect(await said(dm)).toEqual(UNCALLED);
    });

    test("in a turn nobody called, calls whoever the work goes on for, and no one where nobody asked", async () => {
      const agents = `${NEEDS}, requester_kind = 'agent'`;
      expect(await said(await asked(agents))).toEqual(UNCALLED);
      const woken = await asked(agents);
      await client.query(
        `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
           conversation_id, topic_id, armed_turn_id, asked_by_kind,
           asked_by_id, source_ts, created_at, due_at, state, note,
           woken_turn_id)
         SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id,
           topic_id, gen_random_uuid(), 'slack_user', $1, '1.1',
           now() - interval '2 hours', now(), 'pending', 'look again', id
         FROM conversation_turns WHERE id = $2`,
        [ASKER, woken],
      );
      expect(await said(woken)).toEqual(CALLED);
    });
  });

  test("is marked unasked when the agent speaks first, and not when a person asked", async () => {
    for (const [kind, unasked] of [
      ["user", undefined],
      ["agent", true],
    ] as const) {
      const turnId = await turnOf({ threadTs: nextTs() });
      await client.query(
        "UPDATE conversation_turns SET requester_kind = $2 WHERE id = $1",
        [turnId, kind],
      );
      expect(await replies().post(turnId)).toBe("enqueued");
      const [row] = await rowsOfTurn(turnId);
      expect([kind, (row?.body as { unasked?: true }).unasked]).toEqual([
        kind,
        unasked,
      ]);
      // Not left for a later test's claim.
      await client.query(
        "DELETE FROM slack_outbox WHERE conversation_turn_id = $1",
        [turnId],
      );
    }
  });

  test("carries the channels its turn read, from the turn's record and not the answer's words", async () => {
    const turnId = await turnOf({
      threadTs: nextTs(),
      answer: "읽은 곳: #nowhere(지난 7일)",
    });
    await client.query(
      `INSERT INTO conversation_turn_channel_reads
         (turn_id, team_id, channel_id, channel_name, method, since, until, posts)
       VALUES ($1, $2, 'C0SUPPORT', 'support', 'history', now() - interval '7 days', now(), 4)`,
      [turnId, TEAM],
    );
    await replies().post(turnId);
    expect((await rowsOfTurn(turnId))[0]?.body).toMatchObject({
      channels_read: {
        history: [{ id: "C0SUPPORT", name: "support", days: 7 }],
        search: [],
      },
    });
    const plain = await turnOf({
      threadTs: nextTs(),
      answer: "읽은 곳: #nowhere(지난 7일)",
    });
    await replies().post(plain);
    expect((await rowsOfTurn(plain))[0]?.body).not.toHaveProperty(
      "channels_read",
    );
  });

  test("its AI line reads the thread's notice language: the agent card's, else the requester's", async () => {
    const read: (string | undefined)[] = [];
    try {
      for (const one of NOTICE_LOCALE_CASES) {
        const releaseId = `rel-${crypto.randomUUID()}`;
        await seedCardRelease(client, {
          releaseId,
          agentId: AGENT,
          card: one.card,
        });
        await client.query(
          "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
          [AGENT, releaseId],
        );
        await seedRequester(client, { userId: PERSON, locale: one.requester });
        const turnId = await turnOf({ threadTs: nextTs() });
        await replies().post(turnId);
        read.push((await rowsOfTurn(turnId))[0]?.body.locale);
      }
    } finally {
      await seedRequester(client, { userId: PERSON, locale: "ko" });
      await client.query(
        "UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = $1",
        [AGENT],
      );
    }
    // None where neither the card nor the person has one: a reader says English.
    expect(read).toEqual(["en", "ja", "ko", undefined]);
  });

  test("goes to the turn's thread whatever channel the answer names", async () => {
    const threadTs = nextTs();
    const turnId = await turnOf({
      threadTs,
      answer: "Posting in <#C0OTHER9> instead: channel C0OTHER9",
    });
    await replies().post(turnId);
    expect(await rowsOfTurn(turnId)).toMatchObject([
      { channel_id: ROOM, thread_ts: threadTs },
    ]);
    // The claim reads the turn's conversation as the row's scope, so the
    // send's guard keeps no other channel.
    const [claimed] = (
      await outbox().claim({ limit: 10, leaseMs: 60_000 })
    ).filter((row) => row.conversationTurnId === turnId);
    expect(claimed?.conversationScope).toEqual({
      kind: "channel",
      teamId: TEAM,
      channelId: ROOM,
    });
  });

  test.each([
    ["ko", "표 정리를 마쳤습니다. 결과는 README에 있습니다."],
    ["en", "The table is sorted and the results are in the notes."],
    ["ja", "表の整理が終わりました。結果はREADMEにあります。"],
  ])(
    "the AI line of an agent's own turn reads the answer's language: %s",
    async (locale, answer) => {
      const turnId = await turnOf({ threadTs: nextTs(), answer });
      await client.query(
        "UPDATE conversation_turns SET requester_kind = 'agent', requester_id = $2 WHERE id = $1",
        [turnId, AGENT],
      );
      await replies().post(turnId);
      expect((await rowsOfTurn(turnId))[0]?.body.locale).toBe(locale);
    },
  );

  describe("the AI line of a turn no one asked now", () => {
    /** What a wait of the person woke the turn for, delivered to it. */
    const waited =
      (kind: "pr_merged" | "slack_reply") =>
      async (turnId: string, person: string) => {
        const wait = crypto.randomUUID();
        const [repository, number, thread] =
          kind === "pr_merged"
            ? ["acme/app", 7, null]
            : [null, null, `${TEAM}:${ROOM}:${nextTs()}`];
        await client.query(
          `INSERT INTO agent_waits (id, workspace_id, agent_id, topic_id,
             armed_turn_id, source_ts, target_kind, repository_id,
             pull_request_number, slack_thread_key, note, state,
             asked_by_kind, asked_by_id, expires_at)
           SELECT $1, workspace_id, agent_id, topic_id, gen_random_uuid(), $2,
             $3, $4, $5, $6, 'look again', 'waiting', 'user', $7,
             now() + interval '9 days'
           FROM conversation_turns WHERE id = $8`,
          [wait, nextTs(), kind, repository, number, thread, person, turnId],
        );
        await client.query(
          `INSERT INTO inbound_events (id, workspace_id, agent_id, source, kind,
             dedupe_key, target_kind, target_id, facts, state, settled_at,
             conversation_turn_id)
           VALUES (gen_random_uuid(), $1, $2, $3, $4, $5::text, 'wait',
             $5::uuid, '{}', 'delivered', now(), $6)`,
          [
            WORKSPACE,
            AGENT,
            kind === "pr_merged" ? "github_read" : "slack",
            kind,
            wait,
            turnId,
          ],
        );
      };

    const reminded = (turnId: string, person: string) =>
      client.query(
        `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
           conversation_id, topic_id, armed_turn_id, asked_by_kind,
           asked_by_id, source_ts, created_at, due_at, state, note,
           woken_turn_id)
         SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id,
           topic_id, gen_random_uuid(), 'user', $1, $2,
           now() - interval '2 hours', now() - interval '1 minute', 'pending',
           'look again', id
         FROM conversation_turns WHERE id = $3`,
        [person, nextTs(), turnId],
      );

    /** What came back of work the person's turn handed another agent. */
    const cameBack =
      (state: "ended" | "asking") => async (turnId: string, person: string) => {
        const handoff = crypto.randomUUID();
        const message = crypto.randomUUID();
        await client.query(
          `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id,
             receiver_agent_id, giver_topic_id, giver_turn_id, giver_source_ts,
             conversation_id, send_key, state, asked_by_user_id,
             person_wrote_at, receiver_session_id, opened_at, ended_at,
             end_reason)
           SELECT $1, workspace_id, agent_id, gen_random_uuid(), topic_id,
             gen_random_uuid(), $2, conversation_id, $6, $3, $4, now(),
             gen_random_uuid(), now(),
             CASE WHEN $3 = 'ended' THEN now() END,
             CASE WHEN $3 = 'ended' THEN 'done' END
           FROM conversation_turns WHERE id = $5`,
          [handoff, nextTs(), state, person, turnId, handoff],
        );
        await client.query(
          `INSERT INTO handoff_messages (id, handoff_id, sequence, kind,
             written_key, body, delivered_at)
           VALUES ($1, $2, 1, $3, 'one', 'Which table?', now())`,
          [message, handoff, state === "ended" ? "result" : "question"],
        );
        await client.query(
          `INSERT INTO handoff_wakes (turn_id, handoff_id, input_id, attempt,
             told)
           VALUES ($1, $2, gen_random_uuid(), 1, $3)`,
          [
            turnId,
            handoff,
            JSON.stringify([
              { id: handoff, state, messageId: message, emptied: false },
            ]),
          ],
        );
      };

    /** The agent spoke to a post of the person, in a thread another opened. */
    const overheard = async (turnId: string, person: string) => {
      const other = crypto.randomUUID();
      await seedRequester(client, { userId: other, locale: "ja" });
      const [opened, answered] = [nextTs(), nextTs()];
      for (const [ts, author] of [
        [opened, other],
        [answered, person],
      ] as const) {
        const account = `U${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
        await client.query(
          `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
             external_tenant, external_user_id, verified_via, verified_at)
           VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'slack_oidc',
             now())`,
          [WORKSPACE, author, TEAM, account],
        );
        await client.query(
          `INSERT INTO slack_post_authors (workspace_id, team_id, channel_id,
             ts, author_kind, author_id)
           VALUES ($1, $2, $3, $4, 'slack_user', $5)`,
          [WORKSPACE, TEAM, ROOM, ts, account],
        );
      }
      await client.query(
        `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
           conversation_id, grade, slack_team_id, slack_channel_id, refs,
           prompt_version, outcome, decision, reason, judged_at, target_ts,
           turn_id)
         VALUES (gen_random_uuid(), $1, $2, $3, 'buffer_m1', $4, $5,
           ARRAY[$6::text, $7::text], 3, 'judged', 'speak', 'needs_agent',
           now(), $7, $8)`,
        [WORKSPACE, AGENT, CONVERSATION, TEAM, ROOM, opened, answered, turnId],
      );
    };

    test.each([
      ["whoever asked for the pull request it waited for", waited("pr_merged")],
      ["whoever asked for the reply it waited for", waited("slack_reply")],
      ["whoever asked for the reminder", reminded],
      ["whoever asked for the work that came back", cameBack("ended")],
      ["whoever is to answer what that work asks", cameBack("asking")],
      ["whoever wrote the post it answers", overheard],
    ])(
      "reads the language of %s, after the agent card's and before the answer's",
      async (_, wake) => {
        const read: (string | undefined)[] = [];
        try {
          for (const one of NOTICE_LOCALE_CASES) {
            const releaseId = `rel-${crypto.randomUUID()}`;
            await seedCardRelease(client, {
              releaseId,
              agentId: AGENT,
              card: one.card,
            });
            await client.query(
              "UPDATE agents SET active_release_id = $2, activation_revision = 0 WHERE id = $1",
              [AGENT, releaseId],
            );
            const person = crypto.randomUUID();
            await seedRequester(client, {
              userId: person,
              locale: one.requester,
            });
            const turnId = await turnOf({
              threadTs: nextTs(),
              answer: "表の整理が終わりました。",
            });
            await client.query(
              "UPDATE conversation_turns SET requester_kind = 'agent', requester_id = $2 WHERE id = $1",
              [turnId, AGENT],
            );
            await wake(turnId, person);
            await replies().post(turnId);
            const [row] = await rowsOfTurn(turnId);
            expect(row?.body).toMatchObject({ unasked: true });
            // The language alone: no one is named as who asked.
            expect(row?.body).not.toHaveProperty("requested_by");
            read.push(row?.body.locale);
            // Not left for a later test's claim.
            await client.query(
              "DELETE FROM slack_outbox WHERE conversation_turn_id = $1",
              [turnId],
            );
          }
        } finally {
          await client.query(
            "UPDATE agents SET active_release_id = NULL, activation_revision = -1 WHERE id = $1",
            [AGENT],
          );
        }
        expect(read).toEqual(["en", "ja", "ko", "ja"]);
      },
    );
  });

  test("posts nothing for any other decision, none, or one a delete voided", async () => {
    for (const turn of [
      { decision: "no_reply" as const },
      { state: "no_decision" as const },
      { state: "voided_by_delete" as const },
    ]) {
      const turnId = await turnOf({ threadTs: nextTs(), ...turn });
      expect(await replies().post(turnId)).toBe("none");
      expect(await rowsOfTurn(turnId)).toEqual([]);
    }
  });

  test("an agent's own turn that proposed a task posts its proposal instead: one task_proposal row with the proposal's id, once, and no conversation_reply", async () => {
    const threadTs = nextTs();
    const sourceTs = nextTs();
    const topic = crypto.randomUUID();
    const turnId = crypto.randomUUID() as ConversationTurnId;
    // The agent's own turn only runs, and proposes, while its rollout is on.
    const setRollout = (value: string) =>
      client.query(
        "UPDATE agents SET conversation_rollout = $2 WHERE id = $1",
        [AGENT, value],
      );
    const before =
      (
        await client.query<{ conversation_rollout: string }>(
          "SELECT conversation_rollout FROM agents WHERE id = $1",
          [AGENT],
        )
      ).rows[0]?.conversation_rollout ?? "off";
    await setRollout("on");
    await client.query(
      "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', $5, $6, $7)",
      [topic, WORKSPACE, AGENT, CONVERSATION, TEAM, ROOM, threadTs],
    );
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, task_draft, sources, slack_installation_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'agent', $6, 'propose_task', 'three reports', 'I can look into the build.', $7::jsonb, $8::jsonb, $9, now())`,
      [
        turnId,
        WORKSPACE,
        AGENT,
        CONVERSATION,
        topic,
        AGENT,
        JSON.stringify({ goal: "fix it", doneWhen: "green", repository: null }),
        JSON.stringify({
          direct: [{ team_id: TEAM, channel_id: ROOM, ts: sourceTs }],
          inherited: [],
        }),
        INSTALL,
      ],
    );
    await client.query(
      `INSERT INTO conversation_judgments (id, workspace_id, agent_id, conversation_id, grade, slack_team_id, slack_channel_id, refs, prompt_version, outcome, decision, reason, target_ts, turn_id, judged_at)
       VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, ARRAY[$7], 1, 'judged', 'speak', 'needs_agent', $7, $8, now())`,
      [
        crypto.randomUUID(),
        WORKSPACE,
        AGENT,
        CONVERSATION,
        TEAM,
        ROOM,
        sourceTs,
        turnId,
      ],
    );

    try {
      expect(await replies().post(turnId)).toBe("enqueued");
    } finally {
      await setRollout(before);
    }
    // Run again: its effect is written, so nothing more is said.
    expect(await replies().post(turnId)).toBe("none");
    const [proposal] = (
      await client.query<{ id: string }>(
        "SELECT id FROM task_proposals WHERE turn_id = $1",
        [turnId],
      )
    ).rows;
    expect(await rowsOfTurn(turnId)).toMatchObject([
      {
        kind: "task_proposal",
        channel_id: ROOM,
        thread_ts: threadTs,
        body: { text: "I can look into the build.", proposal_id: proposal?.id },
      },
    ]);
  });

  test("a person's routine draft is said by its effect, as its card, whatever the agent's rollout", async () => {
    const threadTs = nextTs();
    const turnId = await turnOf({ threadTs, source: threadTs });
    await client.query(
      `UPDATE conversation_turns SET decision = 'propose_routine',
         answer_text = 'Here is the routine.', routine_draft = $2::jsonb
       WHERE id = $1`,
      [
        turnId,
        JSON.stringify({
          name: "Nightly report",
          instructions: "Sum up the day's failed builds.",
          schedule: { kind: "daily", time: "09:00" },
          timeZone: "Asia/Seoul",
          runTokenMax: null,
        }),
      ],
    );
    await client.query(
      "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, $3, $4, $5, 'mention', $6)",
      [WORKSPACE, AGENT, TEAM, ROOM, threadTs, turnId],
    );
    expect(await replies().post(turnId)).toBe("enqueued");
    expect(await replies().post(turnId)).toBe("none");
    expect(await rowsOfTurn(turnId)).toMatchObject([
      {
        kind: "routine_proposal",
        channel_id: ROOM,
        thread_ts: threadTs,
        body: {
          text: "Here is the routine.",
          routine_proposal: { name: "Nightly report", thread_ts: null },
        },
      },
    ]);
  });

  test("a topic with no Slack thread gets no row: never the top of a channel", async () => {
    const turnId = await turnOf({ threadTs: null, source: nextTs() });
    expect(await replies().post(turnId)).toBe("no_thread");
    expect(await rowsOfTurn(turnId)).toEqual([]);
  });

  test("only when the person wrote first: the agent's answer in a DM topic Slack has not placed opens no DM and gets no row, even for a linked person and an app holding im:write", async () => {
    const dm = crypto.randomUUID();
    await client.query(
      "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
      [dm, WORKSPACE, AGENT, PERSON],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at) VALUES ($1, $2, $3, 'slack', $4, 'U0ADA', 'slack_oidc', now())",
      [crypto.randomUUID(), WORKSPACE, PERSON, TEAM],
    );
    await client.query(
      "UPDATE slack_apps SET bot_scopes = ARRAY['chat:write', 'im:write'] WHERE id = $1",
      [SLACK_APP],
    );
    const topic = crypto.randomUUID();
    await client.query(
      "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind) VALUES ($1, $2, $3, $4, 'dm')",
      [topic, WORKSPACE, AGENT, dm],
    );
    const turnId = crypto.randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, slack_installation_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $6, 'reply', 'asked', 'Here it is.', $7, now())`,
      [turnId, WORKSPACE, AGENT, dm, topic, PERSON, INSTALL],
    );
    try {
      expect(await replies().post(turnId)).toBe("no_thread");
      expect(await rowsOfTurn(turnId)).toEqual([]);
      // Nor is a DM to open offered for it: no message of the person's.
      expect(await outbox().unmirroredInputs(10)).toEqual([]);
    } finally {
      await client.query(
        "UPDATE slack_apps SET bot_scopes = NULL WHERE id = $1",
        [SLACK_APP],
      );
    }
  });

  test("names no requester it cannot read", async () => {
    const turnId = await turnOf({
      threadTs: nextTs(),
      requester: crypto.randomUUID(),
    });
    await replies().post(turnId);
    const [row] = await rowsOfTurn(turnId);
    expect(row?.body).toEqual({ text: "Here it is." });
  });

  test("a source Slack deleted before the send voids the row: nothing goes out (check ③)", async () => {
    const threadTs = nextTs();
    const turnId = await turnOf({ threadTs });
    expect(await replies().post(turnId)).toBe("enqueued");
    await client.query(
      "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, $2, $3, $4, now())",
      [WORKSPACE, TEAM, ROOM, threadTs],
    );
    const claimed = (await outbox().claim({ limit: 10, leaseMs: 60_000 })).find(
      (row) => row.conversationTurnId === turnId,
    );
    if (claimed === undefined) throw new Error("the row was not claimed");
    expect(await outbox().beginSend(claimed)).toBe("voided_by_delete");
  });

  test("[보안] an answer does not go out once its thread is hidden, even one claimed before; the line that asks for a new thread, and another thread's answer, do", async () => {
    const said = async () => {
      const threadTs = nextTs();
      const turnId = await turnOf({ threadTs });
      expect(await replies().post(turnId)).toBe("enqueued");
      return { threadTs, turnId };
    };
    const hidden = await said();
    const other = await said();
    const lineKey = `thread_notice:hidden_thread:${crypto.randomUUID()}`;
    await outbox().enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: SLACK_APP,
      installationId: INSTALL,
      kind: "notice",
      channelId: ROOM,
      threadTs: hidden.threadTs,
      surfaceUserId: "U0PERSON",
      sessionLinkId: null,
      sessionId: null,
      body: { tells: "writeInNewThread", text: "Write in a new thread." },
      dedupeKey: lineKey,
    });
    const claimed = await outbox().claim({ limit: 100, leaseMs: 60_000 });
    await insertHiddenConversation(db, {
      id: crypto.randomUUID(),
      workspaceId: WORKSPACE,
      sessionId: null,
      topicId: crypto.randomUUID(),
      thread: { teamId: TEAM, channelId: ROOM, threadTs: hidden.threadTs },
      reason: "mistake",
      userId: null,
      saw: false,
      at: new Date(),
    });
    const begins = async (
      of: (row: (typeof claimed)[number]) => boolean,
    ): Promise<boolean> => {
      const row = claimed.find(of);
      if (row === undefined) throw new Error("the row was not claimed");
      return (await outbox().beginSend(row)) !== false;
    };
    expect(
      await begins((row) => row.conversationTurnId === hidden.turnId),
    ).toBe(false);
    expect(await begins((row) => row.dedupeKey === lineKey)).toBe(true);
    expect(await begins((row) => row.conversationTurnId === other.turnId)).toBe(
      true,
    );
    expect(await rowsOfTurn(hidden.turnId)).toMatchObject([
      { status: "failed", error_code: "conversation_hidden" },
    ]);
  });

  test("a turn whose sources overflowed is held to any delete in its channel since it began", async () => {
    const turnId = await turnOf({ threadTs: nextTs(), overflow: true });
    expect(await replies().post(turnId)).toBe("enqueued");
    // A message the set cut off: named by no source the row carries.
    await client.query(
      "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at) VALUES ($1, $2, $3, $4, now())",
      [WORKSPACE, TEAM, ROOM, nextTs()],
    );
    const claimed = (await outbox().claim({ limit: 10, leaseMs: 60_000 })).find(
      (row) => row.conversationTurnId === turnId,
    );
    if (claimed === undefined) throw new Error("the row was not claimed");
    expect(await outbox().beginSend(claimed)).toBe("voided_by_delete");
  });

  test("an answer recorded before its agent's delete does not go out after it, claimed already or not, and its row ends; another agent's answer, and a line of no turn, still go", async () => {
    const said = async () => {
      const turnId = await turnOf({ threadTs: nextTs() });
      expect(await replies().post(turnId)).toBe("enqueued");
      return turnId;
    };
    const claimedOf = async () =>
      new Map(
        (await outbox().claim({ limit: 100, leaseMs: 60_000 })).map((row) => [
          row.conversationTurnId ?? row.id,
          row,
        ]),
      );
    const claimedFirst = await said();
    const early = (await claimedOf()).get(claimedFirst);
    if (early === undefined) throw new Error("the row was not claimed");
    const waiting = await said();
    const others = await said();
    await client.query(
      "UPDATE slack_outbox SET agent_id = $2 WHERE conversation_turn_id = $1",
      [others, crypto.randomUUID()],
    );
    const lineKey = `line:${crypto.randomUUID()}`;
    await outbox().enqueue({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: SLACK_APP,
      installationId: INSTALL,
      kind: "notice",
      channelId: ROOM,
      threadTs: nextTs(),
      surfaceUserId: "U0PERSON",
      sessionLinkId: null,
      sessionId: null,
      body: { tells: "statusIdle", text: "A line of no turn." },
      dedupeKey: lineKey,
    });
    const [line] = (
      await client.query<{ id: string }>(
        "SELECT id FROM slack_outbox WHERE dedupe_key = $1",
        [lineKey],
      )
    ).rows;
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [AGENT, PERSON],
    );
    try {
      expect(await outbox().beginSend(early)).toBe(false);
      const claimed = await claimedOf();
      expect([waiting, others, line?.id ?? ""].map((id) => claimed.has(id)))
        // In that order: the deleted agent's answer alone stays.
        .toEqual([false, true, true]);
      const other = claimed.get(others);
      if (other === undefined) throw new Error("the row was not claimed");
      expect(await outbox().beginSend(other)).not.toBe(false);
      await outbox().closeUnaddressed();
      expect(
        (
          await client.query<{ status: string; error_code: string }>(
            "SELECT status, error_code FROM slack_outbox WHERE conversation_turn_id IN ($1, $2)",
            [claimedFirst, waiting],
          )
        ).rows,
      ).toEqual([
        { status: "failed", error_code: "not_addressed" },
        { status: "failed", error_code: "not_addressed" },
      ]);
    } finally {
      await client.query(
        "UPDATE agents SET status = 'active', deleted_at = NULL, deleted_by = NULL WHERE id = $1",
        [AGENT],
      );
    }
  });
});

describe("a web turn's reply decision", () => {
  const WEB_PERSON = crypto.randomUUID();
  const DM_CHANNEL = "D0WEBDM";
  const dms = new Map<string, string>();

  beforeAll(async () => {
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, 'grace@example.com', 'Grace Hopper')",
      [WEB_PERSON],
    );
    await client.query(
      "INSERT INTO linked_accounts (id, workspace_id, user_id, provider, external_tenant, external_user_id, verified_via, verified_at, created_at) VALUES ($1, $2, $3, 'slack', $4, 'U0GRACE', 'slack_oidc', now(), now() - interval '1 hour')",
      [crypto.randomUUID(), WORKSPACE, WEB_PERSON, TEAM],
    );
  });

  /** A web input's turn, decided "reply", in a DM topic of `agent`. */
  async function webTurnOf(input: {
    threadTs: string | null;
    agent?: string;
  }): Promise<ConversationTurnId> {
    const agent = input.agent ?? AGENT;
    // One DM per agent and person.
    let dm = dms.get(agent);
    if (dm === undefined) {
      dm = crypto.randomUUID();
      dms.set(agent, dm);
      await client.query(
        "INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id) VALUES ($1, $2, $3, 'dm', $4)",
        [dm, WORKSPACE, agent, WEB_PERSON],
      );
    }
    const topic = crypto.randomUUID();
    await client.query(
      "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'dm', $5, $6, $7)",
      input.threadTs === null
        ? [topic, WORKSPACE, agent, dm, null, null, null]
        : [topic, WORKSPACE, agent, dm, TEAM, DM_CHANNEL, input.threadTs],
    );
    const turn = crypto.randomUUID() as ConversationTurnId;
    await client.query(
      `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, sources, slack_installation_id, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', 'user', $6, 'reply', 'asked', 'From the web.', $7, NULL, now())`,
      [
        turn,
        WORKSPACE,
        agent,
        dm,
        topic,
        WEB_PERSON,
        JSON.stringify({
          direct: [{ input_id: crypto.randomUUID() }],
          inherited: [],
        }),
      ],
    );
    return turn;
  }

  const outboxRowsOfTurn = async (turnId: string) =>
    (
      await client.query<{
        kind: string;
        channel_id: string;
        thread_ts: string;
        installation_id: string;
        slack_app_id: string;
        agent_id: string;
        session_id: string | null;
        dedupe_key: string;
        body: { text: string; requested_by?: string };
      }>(
        "SELECT kind, channel_id, thread_ts, installation_id, slack_app_id, agent_id, session_id, dedupe_key, body FROM slack_outbox WHERE conversation_turn_id = $1",
        [turnId],
      )
    ).rows;

  test("a web turn whose topic a mirror placed in Slack answers in that thread: one conversation_reply row on the topic's channel and thread_ts, by the agent's own install", async () => {
    const threadTs = nextTs();
    const turnId = await webTurnOf({ threadTs });
    expect(await replies().post(turnId)).toBe("enqueued");
    expect(await replies().post(turnId)).toBe("duplicate");
    expect(await outboxRowsOfTurn(turnId)).toEqual([
      {
        kind: "conversation_reply",
        channel_id: "D0WEBDM",
        thread_ts: threadTs,
        installation_id: INSTALL,
        slack_app_id: SLACK_APP,
        agent_id: AGENT,
        session_id: null,
        dedupe_key: `conversation_reply:${turnId}`,
        body: { text: "From the web.", requested_by: "Grace Hopper" },
      },
    ]);
  });

  test("a web turn whose topic has no Slack thread gets no row: no_thread", async () => {
    const turnId = await webTurnOf({ threadTs: null });
    expect(await replies().post(turnId)).toBe("no_thread");
    expect(await outboxRowsOfTurn(turnId)).toEqual([]);
  });

  test("a web turn takes no other agent's install, nor its own agent's app in another workspace: no_thread", async () => {
    const otherAgent = crypto.randomUUID();
    const otherWorkspace = crypto.randomUUID();
    await client.query(
      withAdminTeam(
        "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'other', 'Other Agent', $3)",
      ),
      [otherAgent, WORKSPACE, crypto.randomUUID()],
    );
    // An app of the same agent id, but another workspace's, installed in the
    // topic's team; and this workspace's AGENT installed there too.
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0ELSEWHERE', 'client-elsewhere', $3)",
      [crypto.randomUUID(), otherWorkspace, otherAgent],
    );
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0ELSEWHERE', $3)",
      [crypto.randomUUID(), otherWorkspace, TEAM],
    );
    const turnId = await webTurnOf({ threadTs: nextTs(), agent: otherAgent });
    expect(await replies().post(turnId)).toBe("no_thread");
    expect(await outboxRowsOfTurn(turnId)).toEqual([]);
  });

  test("a web turn gets no row where its mirror would not go: one-to-one conversations off, the install revoked, or the thread placed for a Slack account linked before", async () => {
    const off = await webTurnOf({ threadTs: nextTs() });
    await client.query("UPDATE agents SET dm_enabled = false WHERE id = $1", [
      AGENT,
    ]);
    try {
      expect(await replies().post(off)).toBe("no_thread");
    } finally {
      await client.query("UPDATE agents SET dm_enabled = true WHERE id = $1", [
        AGENT,
      ]);
    }
    expect(await outboxRowsOfTurn(off)).toEqual([]);

    const revoked = await webTurnOf({ threadTs: nextTs() });
    await client.query(
      "UPDATE slack_installations SET status = 'revoked', revoked_at = now() WHERE id = $1",
      [INSTALL],
    );
    try {
      expect(await replies().post(revoked)).toBe("no_thread");
    } finally {
      await client.query(
        "UPDATE slack_installations SET status = 'pending', revoked_at = NULL WHERE id = $1",
        [INSTALL],
      );
    }
    expect(await outboxRowsOfTurn(revoked)).toEqual([]);

    // Placed before the person's live link: the old account's DM.
    const relinked = await webTurnOf({ threadTs: nextTs() });
    await client.query(
      "UPDATE conversation_topics SET created_at = now() - interval '2 hours' WHERE id = (SELECT topic_id FROM conversation_turns WHERE id = $1)",
      [relinked],
    );
    expect(await replies().post(relinked)).toBe("no_thread");
    expect(await outboxRowsOfTurn(relinked)).toEqual([]);
  });

  /** The person's web message in the turn's topic, owed its mirror. */
  async function owedInput(turnId: ConversationTurnId) {
    const id = crypto.randomUUID() as ConversationInputId;
    await client.query(
      "INSERT INTO conversation_inputs (id, workspace_id, agent_id, topic_id, seq, requester_kind, requester_id, client_message_id, body, slack_mirror) SELECT $1, workspace_id, agent_id, topic_id, 1, 'user', requester_id, $2, 'hello from the web', 'pending' FROM conversation_turns WHERE id = $3",
      [id, crypto.randomUUID(), turnId],
    );
    return id;
  }

  /** The input's mirror, enqueued for the top of the DM. */
  async function enqueuedMirror(inputId: ConversationInputId) {
    expect(
      await outbox().enqueue({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        appId: SLACK_APP,
        installationId: INSTALL,
        kind: "input_mirror",
        channelId: DM_CHANNEL,
        threadTs: "",
        surfaceUserId: null,
        sessionId: null,
        sessionLinkId: null,
        body: { text: "hello from the web" },
        dedupeKey: `input_mirror:${inputId}`,
        inputId,
      }),
    ).toBe("enqueued");
  }

  /** The mirror row as a send left it: under way, waiting out a 429, sent, failed. */
  const mirrorRow = (
    inputId: ConversationInputId,
    status: "sending" | "pending" | "sent" | "failed",
    errorCode: string | null = null,
  ) =>
    client.query(
      "UPDATE slack_outbox SET status = $2, error_code = $3, claim_token = CASE WHEN $2 = 'sending' THEN gen_random_uuid() END, lease_expires_at = CASE WHEN $2 = 'sending' THEN now() + interval '1 minute' END WHERE input_id = $1",
      [inputId, status, errorCode],
    );

  test("an answer ended before its topic's mirror is posted waits for it, through a rate limit, and goes once into the thread the mirror opened", async () => {
    const turnId = await webTurnOf({ threadTs: null });
    const inputId = await owedInput(turnId);
    // Nothing enqueued of the mirror yet: the answer waits, no row.
    expect(await replies().post(turnId)).toBe("mirror_pending");
    await enqueuedMirror(inputId);
    expect(await replies().post(turnId)).toBe("mirror_pending");
    await mirrorRow(inputId, "sending");
    expect(await replies().post(turnId)).toBe("mirror_pending");
    // Slack's 429 is a wait, not a failure: the answer still waits.
    await mirrorRow(inputId, "pending", "ratelimited");
    expect(await replies().post(turnId)).toBe("mirror_pending");
    expect(await outboxRowsOfTurn(turnId)).toEqual([]);
    // The send's settle: the post opened the thread and places the topic.
    const threadTs = nextTs();
    await mirrorRow(inputId, "sent");
    expect(
      await db.transaction((tx) =>
        mirrorPosted(
          tx,
          {
            workspaceId: WORKSPACE,
            inputId,
            installationId: INSTALL,
            channelId: DM_CHANNEL,
            threadTs: "",
          },
          threadTs,
        ),
      ),
    ).toBe("linked");
    expect(await replies().post(turnId)).toBe("enqueued");
    expect(await replies().post(turnId)).toBe("duplicate");
    expect(await outboxRowsOfTurn(turnId)).toEqual([
      {
        kind: "conversation_reply",
        channel_id: DM_CHANNEL,
        thread_ts: threadTs,
        installation_id: INSTALL,
        slack_app_id: SLACK_APP,
        agent_id: AGENT,
        session_id: null,
        dedupe_key: `conversation_reply:${turnId}`,
        body: { text: "From the web.", requested_by: "Grace Hopper" },
      },
    ]);
  });

  test("an answer whose topic's mirror failed for good ends with no row: no_thread", async () => {
    const turnId = await webTurnOf({ threadTs: null });
    const inputId = await owedInput(turnId);
    await enqueuedMirror(inputId);
    await mirrorRow(inputId, "failed", "channel_not_found");
    expect(await replies().post(turnId)).toBe("no_thread");
    expect(await outboxRowsOfTurn(turnId)).toEqual([]);
  });

  test("an answer whose topic's mirror is no target, or unconfirmed, does not wait: no_thread", async () => {
    for (const mirror of ["not_target", "unconfirmed"]) {
      const turnId = await webTurnOf({ threadTs: null });
      const inputId = await owedInput(turnId);
      await client.query(
        "UPDATE conversation_inputs SET slack_mirror = $2 WHERE id = $1",
        [inputId, mirror],
      );
      expect(await replies().post(turnId), mirror).toBe("no_thread");
      expect(await outboxRowsOfTurn(turnId)).toEqual([]);
    }
  });

  test("a Slack turn keeps its own install alone: one not of its agent's app is no_thread, never the install a mirror would take", async () => {
    const turnId = await turnOf({ threadTs: nextTs() });
    const foreign = crypto.randomUUID();
    await client.query(
      "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0FOREIGN', $3)",
      [foreign, WORKSPACE, TEAM],
    );
    await client.query(
      "UPDATE conversation_turns SET slack_installation_id = $2 WHERE id = $1",
      [turnId, foreign],
    );
    expect(await replies().post(turnId)).toBe("no_thread");
    expect(await rowsOfTurn(turnId)).toEqual([]);
  });
});

describe("the table's conversation_reply rule", () => {
  let turnId: ConversationTurnId;
  beforeEach(async () => {
    turnId = await turnOf({ threadTs: nextTs() });
  });
  const entry = (
    over: Pick<
      Partial<SurfaceOutboxRow>,
      "threadTs" | "sessionId" | "conversationTurnId"
    > & {
      kind?: "conversation_reply" | "reply";
    },
  ): SurfaceOutboxEntry => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    appId: SLACK_APP,
    installationId: INSTALL,
    kind: "conversation_reply",
    channelId: ROOM,
    threadTs: nextTs(),
    surfaceUserId: null,
    sessionId: null,
    sessionLinkId: null,
    body: { text: "Done." },
    dedupeKey: `conversation_reply:${crypto.randomUUID()}`,
    conversationTurnId: turnId,
    ...over,
  });

  test("refuses a conversation reply with no thread_ts", async () => {
    await expect(outbox().enqueue(entry({ threadTs: "" }))).rejects.toThrow();
  });

  test("refuses one with a session, or with no turn, and a turn on another kind", async () => {
    for (const refused of [
      entry({ sessionId: crypto.randomUUID() }),
      entry({ conversationTurnId: null }),
      entry({ kind: "reply" }),
    ]) {
      await expect(outbox().enqueue(refused)).rejects.toThrow();
    }
  });
});
