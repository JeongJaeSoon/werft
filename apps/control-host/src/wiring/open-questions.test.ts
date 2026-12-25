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
import * as schema from "@werft-ai/db";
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

/** The agent called at `askedTs` and its reply at `answeredTs`, in the thread too. */
async function turn(
  askedTs: string,
  answeredTs: string,
  options: {
    asker?: string;
    text?: string;
    decision?: string;
    requester?: string;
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
      JSON.stringify({ slackUserId: asker }),
    ],
  );
  await client.query(
    "INSERT INTO conversation_engagements (workspace_id, agent_id, team_id, channel_id, ts, kind, conversation_turn_id) VALUES ($1, $2, 'T1', 'C1', $3, 'mention', $4)",
    [WORKSPACE, agent, askedTs, id],
  );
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
  thread.push(
    { ts: askedTs, user: asker, text: `<@${BOT}> every morning at 10` },
    // Posted under the agent's name, so Slack gives it with no user.
    {
      ts: answeredTs,
      botId: "B0BOT",
      subtype: "bot_message",
      text: options.text ?? QUESTION,
      ...options.post,
    },
  );
}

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
  }).openTo(reply);
}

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
