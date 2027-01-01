import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  conversationIdSchema,
  conversationInputIdSchema,
  conversationJudgmentIdSchema,
  conversationTopicIdSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { withAdminTeam } from "@werft-ai/db/testing/fixture-agent";
import type { ClaimedReplyJudgment } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { slackOpenQuestions } from "./open-questions.ts";

// The question open to a reply's writer, over the turns, the outbox and the
// inbox as the database keeps them; Slack's thread alone is a stand-in.

const BOT = "U0BOT";
const ASKER = "U0ASKER";
const OTHER = "U0OTHER";
const WORKSPACE = randomUUID();
const INSTALL = randomUUID();
const SLACK_APP = randomUUID();
const CONVERSATION = conversationIdSchema.parse(randomUUID());
const QUESTION = "Which repository should I look at?";

let client: PGlite;
let db: Database;
let agent: string;
let topicId: ReturnType<typeof conversationTopicIdSchema.parse>;
let thread: {
  ts: string;
  user?: string;
  botId?: string;
  subtype?: string;
  text: string;
}[];
let threadReads: number;
let held: string | null;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  // The rows a row names are not what is under test; skip their foreign keys.
  await client.exec("SET session_replication_role = replica");
}, 60_000);
afterAll(() => client.close());

beforeEach(async () => {
  await client.exec(
    "DELETE FROM slack_apps; DELETE FROM slack_installations; DELETE FROM slack_inbound_events; DELETE FROM deleted_sources",
  );
  agent = randomUUID();
  topicId = conversationTopicIdSchema.parse(randomUUID());
  thread = [];
  threadReads = 0;
  held = "held";
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0APP', 'T1')",
    [INSTALL, WORKSPACE],
  );
  await client.query(
    "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) VALUES ($1, $2, 'agent', 'created', 'https://console.example/slack', 'A0APP', 'client', $3)",
    [SLACK_APP, WORKSPACE, agent],
  );
  await client.query(
    withAdminTeam(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id, conversation_rollout) VALUES ($1, $2, $4, 'Notes', $3, 'on')",
    ),
    [agent, WORKSPACE, randomUUID(), agent],
  );
  await client.query(
    "INSERT INTO conversation_topics (id, workspace_id, agent_id, conversation_id, conversation_kind, slack_team_id, slack_channel_id, slack_thread_ts) VALUES ($1, $2, $3, $4, 'channel', 'T1', 'C1', $5)",
    [topicId, WORKSPACE, agent, CONVERSATION, at(1)],
  );
});

const at = (second: number) =>
  `17613000${String(second).padStart(2, "0")}.000100`;

/**
 * The agent called at `askedTs` and its reply at `answeredTs`, in the thread
 * too. `woken`: by what came back of work handed on for that call, or by a
 * follow-up it set.
 */
async function turn(
  askedTs: string,
  answeredTs: string,
  options: {
    asker?: string;
    text?: string;
    decision?: string;
    requester?: string;
    woken?: "handoff" | "follow_up";
    post?: { user: string };
  } = {},
) {
  const id = randomUUID();
  const asker = options.asker ?? ASKER;
  await client.query(
    `INSERT INTO conversation_turns (id, workspace_id, agent_id, conversation_id, topic_id, origin, state, requester_kind, requester_id, decision, decision_reason, answer_text, sources, slack_installation_id, slack_subject, ended_at)
     VALUES ($1, $2, $3, $4, $5, 'm2', 'decided', $6, $7, $8, 'asked', 'x', '{"direct":[],"inherited":[]}', $9, $10::jsonb, now())`,
    [
      id,
      WORKSPACE,
      agent,
      CONVERSATION,
      topicId,
      options.requester ?? "user",
      randomUUID(),
      options.decision ?? "reply",
      INSTALL,
      options.woken ? null : JSON.stringify({ slackUserId: asker }),
    ],
  );
  if (options.woken === "follow_up") {
    await client.query(
      `INSERT INTO conversation_follow_ups (id, workspace_id, agent_id, conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id, source_ts, due_at, ended_at, state, woken_turn_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'slack_user', $7, $8, now() + interval '1 hour', now(), 'woken', $9)`,
      [
        randomUUID(),
        WORKSPACE,
        agent,
        CONVERSATION,
        topicId,
        randomUUID(),
        asker,
        askedTs,
        id,
      ],
    );
  } else if (options.woken === "handoff") {
    const handoffId = randomUUID();
    await client.query(
      `INSERT INTO agent_handoffs (id, workspace_id, giver_agent_id, receiver_agent_id, giver_topic_id, giver_turn_id, giver_source_ts, conversation_id, send_key, asked_by_user_id, person_wrote_at, next_open_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'one', $9, now(), now())`,
      [
        handoffId,
        WORKSPACE,
        agent,
        randomUUID(),
        topicId,
        randomUUID(),
        askedTs,
        CONVERSATION,
        randomUUID(),
      ],
    );
    await client.query(
      "INSERT INTO handoff_wakes (turn_id, handoff_id, input_id, attempt, told) VALUES ($1, $2, $3, 1, '[]')",
      [id, handoffId, randomUUID()],
    );
  } else {
    await client.query(
      "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, 'T1', 'C1', $3, 'mention', $4)",
      [WORKSPACE, agent, askedTs, id],
    );
    thread.push({
      ts: askedTs,
      user: asker,
      text: `<@${BOT}> every morning at 10`,
    });
  }
  await client.query(
    `INSERT INTO slack_outbox (id, workspace_id, installation_id, slack_app_id, agent_id, kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts, conversation_turn_id, sources)
     VALUES ($1, $2, $3, $4, $5, 'conversation_reply', 'C1', $6, '{"text":"x"}', $7, 'sent', $8, $9, '{"direct":[],"inherited":[]}')`,
    [
      randomUUID(),
      WORKSPACE,
      INSTALL,
      SLACK_APP,
      agent,
      at(1),
      `conversation_reply:${id}`,
      answeredTs,
      id,
    ],
  );
  // Posted under the agent's name, so Slack gives it with no user.
  thread.push({
    ts: answeredTs,
    botId: "B0BOT",
    subtype: "bot_message",
    text: options.text ?? QUESTION,
    ...options.post,
  });
  return id;
}

/** The question of work handed on for `askedTs`, and the turn told that it waits for the asker. */
const awaitedIn = (askedTs: string, turnId: string) =>
  client.query(
    `INSERT INTO handoff_messages (handoff_id, sequence, kind, written_key, body, asker_awaited_at, asker_awaited_turn_id)
     SELECT id, 1, 'question', 'q', 'Which year?', now(), $3 FROM agent_handoffs WHERE giver_topic_id = $1 AND giver_source_ts = $2`,
    [topicId, askedTs, turnId],
  );

/** The question a reply is asked of, null for none. */
async function openTo(...reply: Parameters<typeof lookFor>) {
  const found = await lookFor(...reply);
  return typeof found === "string" ? null : found;
}

/** The question or why there is none, the reply posted in the thread. */
function lookFor(ts: string, replier = ASKER, text = "acme/web") {
  if (!thread.some((post) => post.ts === ts)) {
    thread.push({ ts, user: replier, text });
  }
  const inputId = conversationInputIdSchema.parse(randomUUID());
  const reply: ClaimedReplyJudgment = {
    id: conversationJudgmentIdSchema.parse(randomUUID()),
    freshTill: new Date(),
    held: true,
    replier,
    botUserIds: [BOT],
    subject: {
      grade: "m1_engaged",
      workspaceId: WORKSPACE,
      agentId: agent,
      conversationId: CONVERSATION,
      teamId: "T1",
      channelId: "C1",
      threadTs: at(1),
      topicId,
      key: inputId,
      posts: [
        {
          inputId,
          ts,
          body: text,
          receivedAt: new Date(),
          editMark: null,
          sources: [],
        },
      ],
    },
  };
  return slackOpenQuestions({
    db,
    secrets: () => ({ get: async () => held }) as never,
    slack: {
      threadReplies: async (_token, { latest }) => {
        threadReads += 1;
        return {
          messages: thread.filter((post) => post.ts <= (latest ?? post.ts)),
          nextCursor: null,
        };
      },
    },
    consoleOrigin: null,
  }).openTo(reply);
}

type Said = {
  kind: string;
  slack_user_id: string | null;
  thread_ts: string;
  body: { tells: string; text: string; for_members?: string };
};
/** What the thread is told of answers not read, oldest first. */
const told = async () =>
  (
    await client.query<Said>(
      "SELECT kind, slack_user_id, thread_ts, body FROM slack_outbox WHERE dedupe_key LIKE 'answer_not_read:%' ORDER BY created_at",
    )
  ).rows;

const inbox = async () =>
  (
    await client.query<{ event_id: string; payload: { event: unknown } }>(
      "SELECT event_id, payload FROM slack_inbound_events ORDER BY event_time",
    )
  ).rows;

describe("the question open to a reply's writer", () => {
  test("is the one their own call ended on, whoever wrote since; answered, the reply is in the inbox as their mention", async () => {
    await turn(at(1), at(2));
    thread.push({ ts: at(3), user: OTHER, text: "acme/web broke again" });
    const question = await openTo(at(4));
    expect(question?.text).toBe(QUESTION);
    expect(question?.taken).toBeUndefined();
    expect(await inbox()).toEqual([]);
    await question?.answered();
    await question?.answered();
    const rows = await inbox();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload.event).toMatchObject({
      type: "app_mention",
      user: ASKER,
      text: `<@${BOT}> acme/web`,
      ts: at(4),
      thread_ts: at(1),
      answered: { posts: [{ ts: at(1) }, { ts: at(2), own: true }] },
    });
  });

  test("takes one answer: a second reply finds none, the first judged again finds it taken", async () => {
    await turn(at(1), at(2));
    await (await openTo(at(4)))?.answered();
    expect(await lookFor(at(5))).toBe("answered_before");
    expect((await openTo(at(4)))?.taken).toBe(true);
  });

  describe("whose answer no judgment could read", () => {
    /** The channel known to be the company's own, or not. */
    const channelOf = async (own: boolean) => {
      await client.exec(
        "DELETE FROM surface_bindings; DELETE FROM slack_outbox",
      );
      await client.query(
        "INSERT INTO surface_bindings (id, workspace_id, installation_id, external_surface_id, surface_kind, status, mode, ceiling_actions, ceiling_disclosure, agent_id, external_shared, external_shared_at) VALUES ($1, $2, $3, 'C1', 'public_channel', 'ready', 'on', '{}', 'full', $4, $5, now())",
        [randomUUID(), WORKSPACE, INSTALL, agent, !own],
      );
    };

    test.each([
      ["budget", "budgetAccountAgent", "budgetUntold"],
      ["unknown_price_tokens", "unknownPriceTokens", "unknownPriceTokens"],
      ["budget_zero", "agentUnavailable", "agentUnavailable"],
      ["model_refused", "mentionExpiredShort", "mentionExpiredShort"],
      ["model_failed", "mentionFailed", "mentionFailed"],
    ] as const)(
      "is told once, in the words of a mention refused for it: %s",
      async (why, inside, outside) => {
        for (const [own, message] of [
          [true, inside],
          [false, outside],
        ] as const) {
          await client.exec(
            "DELETE FROM conversation_turns; DELETE FROM conversation_engagements",
          );
          thread = [];
          await channelOf(own);
          await turn(at(1), at(2));
          await (await openTo(at(4)))?.notRead(why);
          await (await openTo(at(5)))?.notRead("model_failed");
          const lines = await told();
          expect(lines.map(({ body }) => body.tells)).toEqual([message]);
          const [line] = lines;
          expect(line?.thread_ts).toBe(at(1));
          expect(line?.body.text).not.toMatch(/80|<@/);
          expect(line?.slack_user_id).toBe(
            line?.kind === "notice" ? ASKER : null,
          );
          expect(await inbox()).toEqual([]);
        }
      },
    );

    test.each([
      ["to the company alone, they are named", true],
      ["where others read along, they are not", false],
    ])("with no budget set, the owners who can set one: %s", async (_, own) => {
      const [member, owner] = [randomUUID(), randomUUID()];
      await client.query(
        "INSERT INTO users (id, display_name, email) VALUES ($1, 'Member', $3), ($2, 'The Owner', $4)",
        [member, owner, `${member}@example.test`, `${owner}@example.test`],
      );
      await client.query(
        "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'owner')",
        [WORKSPACE, member, owner],
      );
      await channelOf(own);
      const id = await turn(at(1), at(2));
      await client.query(
        "UPDATE conversation_turns SET requester_id = $2 WHERE id = $1",
        [id, member],
      );
      await (await openTo(at(4)))?.notRead("budget_zero");
      const lines = await told();
      expect(lines).toHaveLength(1);
      const body = lines[0]?.body;
      expect(body?.text.includes("The Owner")).toBe(own);
      expect(body?.tells === "agentUnavailable").toBe(!own);
    });

    test("stays open past the line that says so, for the answer that is read", async () => {
      await channelOf(true);
      await turn(at(1), at(2));
      await (await openTo(at(4)))?.notRead("budget");
      await client.query(
        "UPDATE slack_outbox SET status = 'sent', slack_ts = $1 WHERE dedupe_key LIKE 'answer_not_read:%'",
        [at(5)],
      );
      thread.push({
        ts: at(5),
        user: BOT,
        text: "The monthly budget is used up.",
      });
      const question = await openTo(at(6));
      expect(question?.text).toBe(QUESTION);
      await question?.answered();
      expect(await inbox()).toHaveLength(1);
    });
  });

  test("is as much the agent's posted as the app itself, with its user", async () => {
    await turn(at(1), at(2), { post: { user: BOT } });
    expect((await openTo(at(4)))?.text).toBe(QUESTION);
  });

  test("a post under another's name is not the agent's: another agent's, or a person's its app posted for them", async () => {
    await turn(at(1), at(2));
    const post = async (ts: string, agentId: string, kind: string) => {
      await client.query(
        `INSERT INTO slack_outbox (id, workspace_id, installation_id, slack_app_id, agent_id, kind, channel_id, thread_ts, body, dedupe_key, status, slack_ts, input_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'C1', $7, '{"text":"x"}', $9, 'sent', $8, $10)`,
        [
          randomUUID(),
          WORKSPACE,
          INSTALL,
          SLACK_APP,
          agentId,
          kind,
          at(1),
          ts,
          randomUUID(),
          kind === "input_mirror" ? randomUUID() : null,
        ],
      );
      thread.push({ ts, botId: "B0ANY", text: "Any news?" });
    };
    await post(at(3), randomUUID(), "routine_notice");
    await post(at(4), agent, "input_mirror");
    await post(at(5), agent, "instruction");
    // The agent only reacted to this one.
    await post(at(6), agent, "reaction");
    expect((await openTo(at(7)))?.text).toBe(QUESTION);
    await post(at(8), agent, "routine_notice");
    expect(await lookFor(at(9))).toBe("last_post_not_to_them");
  });

  test("takes one of each person it asked", async () => {
    await turn(at(1), at(2));
    await (await openTo(at(4)))?.answered();
    await turn(at(5), at(6), { asker: OTHER });
    await (await openTo(at(7), OTHER))?.answered();
    expect(await inbox()).toHaveLength(2);
  });

  test("[보안] is the one the agent asked once work it handed on for them came back, and nobody else's", async () => {
    await turn(at(1), at(2), { text: "I handed it on." });
    await turn(at(3), at(4), { asker: OTHER, text: "Done." });
    await turn(at(1), at(5), { woken: "handoff", text: "Which year?" });
    expect(await openTo(at(6), OTHER)).toBeNull();
    const question = await openTo(at(7), ASKER, "This year.");
    expect(question?.text).toBe("Which year?");
    await question?.answered();
    const [row] = await inbox();
    expect(row?.payload.event).toMatchObject({
      type: "app_mention",
      user: ASKER,
      ts: at(7),
      answered: { posts: [{ ts: at(1) }, { ts: at(5), own: true }] },
    });
  });

  test("[보안] stands after the agent told somebody else that it waits for the asker, and stays the asker's alone", async () => {
    await turn(at(1), at(2), { text: "I handed it on." });
    await turn(at(1), at(3), { woken: "handoff", text: "Which year?" });
    const told = await turn(at(4), at(5), {
      asker: OTHER,
      text: "I am waiting for the answer of the person who asked.",
    });
    // Said of nothing handed on, it is another's answer as any.
    expect(await openTo(at(6))).toBeNull();
    await awaitedIn(at(1), told);
    expect(await openTo(at(7), OTHER)).toBeNull();
    const question = await openTo(at(8), ASKER, "This year.");
    expect(question?.text).toBe("Which year?");
    await question?.answered();
    expect(await openTo(at(9))).toBeNull();
  });

  test("[보안] is none once the agent wrote something else after it said it waits", async () => {
    await turn(at(1), at(2), { text: "I handed it on." });
    await turn(at(1), at(3), { woken: "handoff", text: "Which year?" });
    await awaitedIn(at(1), await turn(at(4), at(5), { asker: OTHER }));
    await turn(at(6), at(7), { asker: OTHER, text: "And which day?" });
    expect(await openTo(at(8))).toBeNull();
  });

  test("is none of a turn a follow-up woke: only work handed on brings the call back", async () => {
    await turn(at(1), at(2), { text: "I will look again." });
    await turn(at(1), at(5), { woken: "follow_up", text: "Which year?" });
    expect(await openTo(at(6))).toBeNull();
  });

  test("a mention of theirs after it answered it; one that came after the reply did not", async () => {
    await turn(at(1), at(2));
    await turn(at(4), at(9), { text: "Done." });
    expect(await lookFor(at(5))).toBe("answered_before");
    expect((await openTo(at(3)))?.text).toBe(QUESTION);
  });

  test("is none of someone else's, and Slack is not even read for them", async () => {
    await turn(at(1), at(2));
    expect(await lookFor(at(4), OTHER)).toBe("no_turn_of_theirs");
    expect(threadReads).toBe(0);
  });

  test("is none when the last thing the agent wrote is no question, or was another's", async () => {
    await turn(at(1), at(2));
    await turn(at(3), at(4), { asker: OTHER, text: "And which day?" });
    expect(await lookFor(at(5))).toBe("last_post_not_to_them");
    await turn(at(6), at(7), { text: "Done." });
    expect(await lookFor(at(8))).toBe("last_post_asks_nothing");
  });

  test.each([
    ["muted", "UPDATE conversation_topics SET muted_at = now()"],
    [
      "of an agent whose rollout is not on",
      "UPDATE agents SET conversation_rollout = 'shadow'",
    ],
  ])("is none in a thread %s", async (_which, change) => {
    await turn(at(1), at(2));
    await client.exec(change);
    expect(await lookFor(at(4))).toBe("no_turn_of_theirs");
  });

  const markDeleted = (ts: string, reason: string, channel = "C1") =>
    client.query(
      "INSERT INTO deleted_sources (workspace_id, team_id, channel_id, ts, deleted_at, reason) VALUES ($1, 'T1', $2, $3, now(), $4)",
      [WORKSPACE, channel, ts, reason],
    );

  test.each(["slack_deleted", "admin_deleted"])(
    "stands without the request once that is %s, and is none once it is itself",
    async (reason) => {
      await turn(at(1), at(2));
      await markDeleted(at(1), reason, "C2");
      const posts = async () => {
        await client.exec("DELETE FROM slack_inbound_events");
        await (await openTo(at(4)))?.answered();
        const [row] = await inbox();
        return row?.payload.event;
      };
      expect(await posts()).toMatchObject({
        answered: { posts: [{ ts: at(1) }, { ts: at(2) }] },
      });
      await markDeleted(at(1), reason);
      expect(await posts()).toMatchObject({
        text: `<@${BOT}> acme/web`,
        answered: { posts: [{ ts: at(2), own: true }] },
      });
      await markDeleted(at(2), reason);
      expect(await posts()).toBeUndefined();
    },
  );

  test("is none of a turn no person called for, nor with no token to read the thread", async () => {
    await turn(at(1), at(2), { requester: "slack_bot" });
    expect(await lookFor(at(4))).toBe("no_turn_of_theirs");
    await turn(at(5), at(6));
    held = null;
    expect(await lookFor(at(7))).toBe("no_bot_token");
    expect(threadReads).toBe(0);
    await client.exec("DELETE FROM slack_apps");
    expect(await lookFor(at(7))).toBe("no_slack_app");
  });
});
