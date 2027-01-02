import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import {
  type AskedTurn,
  askedWordsOf,
  type NoOpenQuestion,
} from "@werft-ai/platform";
import type { SlackThreadMessage } from "./slack-config-api.ts";
import {
  recordQuestionAnswer,
  slackAboutSubject,
  slackAnsweredSchema,
  slackMessageAbout,
  slackMessageToWork,
  slackPostsAbout,
  slackQuestionTo,
} from "./slack-question-answer.ts";

const BOT = "U0BOT";
const ASKER = "U0ASKER";
const says = (
  ts: string,
  user: string,
  text: string,
  over: Partial<SlackThreadMessage> = {},
): SlackThreadMessage => ({ ts, user, text, ...over });
const turn = (askedTs: string, answeredTs: string | null): AskedTurn => ({
  turnId: randomUUID() as ConversationTurnId,
  askedTs,
  answeredTs,
  installationId: "inst",
});

const root = says("1.0", ASKER, `<@${BOT}> every morning at 10`);
const question = says("1.5", BOT, "Which repository should I look at?");
const answer = says("2.0", ASKER, "acme/web");
const TURNS = [turn("1.0", "1.5")];

/** A post under a name, as the agent's go out: Slack gives it with no user. */
const named = ({ user: _, ...post }: SlackThreadMessage) => ({
  ...post,
  botId: "B0BOT",
  subtype: "bot_message",
});

type Read = {
  turns?: AskedTurn[];
  slackUserId?: string;
  nextCursor?: string;
  ts?: string;
  deleted?: string[];
  /** The agent's posts went out as the app itself, so with its user. */
  asApp?: true;
  /** Posts under a name that are not the agent's. */
  others?: string[];
};
const lookFor = (messages: SlackThreadMessage[], options: Read = {}) => {
  const sent = messages.flatMap(({ ts, user }) =>
    user === BOT && !options.others?.includes(ts) ? [ts] : [],
  );
  return slackQuestionTo(
    {
      threadReplies: async () => ({
        messages: messages.map((post) =>
          post.user === BOT && options.asApp === undefined ? named(post) : post,
        ),
        nextCursor: options.nextCursor ?? null,
      }),
    },
    "bot-token",
    { channelId: "C1", threadTs: "1.0", ts: options.ts ?? "2.0" },
    {
      botUserId: BOT,
      sent: async (tss) => tss.filter((ts) => sent.includes(ts)),
      slackUserId: options.slackUserId ?? ASKER,
    },
    options.turns ?? TURNS,
    options.deleted ?? [],
  );
};
const read = async (...asked: Parameters<typeof lookFor>) => {
  const found = await lookFor(...asked);
  if (typeof found === "string") throw new Error(found);
  return found;
};

describe("what a reply would answer", () => {
  test("a question posted as the app itself is as much the agent's", async () => {
    const found = await read([root, question, answer], { asApp: true });
    expect(found.question).toBe(question.text);
  });

  test("a post under a name that the agent did not send is not its own", async () => {
    const other = says("1.8", BOT, "Shall we deploy?");
    const found = await read([root, question, other, answer], {
      others: ["1.8"],
    });
    expect(found.question).toBe(question.text);
  });

  test("the agent's question about what its writer asked for, with that request", async () => {
    expect(await read([root, question, answer])).toEqual({
      question: "Which repository should I look at?",
      reply: answer,
      posts: [
        { ts: "1.0", own: false, text: "every morning at 10" },
        { ts: "1.5", own: true, text: question.text },
      ],
    });
  });

  test.each([
    ["still gives", [root, question, answer]],
    ["no longer gives", [question, answer]],
  ])(
    "the question alone, when the request was deleted and Slack %s it",
    async (_how, messages) => {
      const found = await read(messages, { deleted: ["1.0"] });
      expect(found?.question).toBe(question.text);
      expect(found?.posts.map((post) => post.ts)).toEqual(["1.5"]);
    },
  );

  test("someone else's word in between changes nothing", async () => {
    const between = says("1.7", "U0OTHER", "acme/web is down, by the way?");
    const found = await read([root, question, between, answer]);
    expect(found?.question).toBe(question.text);
    expect(found?.posts.map((post) => post.ts)).toEqual(["1.0", "1.5"]);
  });

  test("a question answered with another is followed back to the request", async () => {
    const found = await read(
      [
        root,
        question,
        says("1.6", ASKER, "the web one"),
        says("1.8", BOT, "acme/web or acme/web-old?"),
        answer,
      ],
      { turns: [...TURNS, turn("1.6", "1.8")] },
    );
    expect(found?.question).toBe("acme/web or acme/web-old?");
    expect(found?.posts.map((post) => [post.ts, post.own])).toEqual([
      ["1.0", false],
      ["1.5", true],
      ["1.6", false],
      ["1.8", true],
    ]);
  });

  test("the request goes with its files", async () => {
    const files = [{ id: "F1", name: "plan.pdf" }];
    const found = await read([{ ...root, files }, question, answer]);
    expect(found?.posts[0]?.files).toEqual(files);
  });

  test.each<[string, SlackThreadMessage[], Read, NoOpenQuestion]>([
    [
      "the agent's last post asks nothing",
      [root, says("1.5", BOT, "I put it up."), answer],
      {},
      "last_post_asks_nothing",
    ],
    [
      "the last post is another turn's, of someone else",
      [root, question, says("1.8", BOT, "And which day?"), answer],
      {},
      "last_post_not_to_them",
    ],
    [
      "the question was someone else's",
      [root, question, answer],
      { turns: [] },
      "last_post_not_to_them",
    ],
    [
      "the writer is not who asked for the turn",
      [root, question, says("2.0", "U0OTHER", "acme/web")],
      { slackUserId: "U0OTHER" },
      "request_not_in_thread",
    ],
    [
      "the request is not in the thread",
      [question, answer],
      { turns: [turn("1.2", "1.5")] },
      "request_not_in_thread",
    ],
    [
      "the question was deleted",
      [root, question, answer],
      { deleted: ["1.5"] },
      "no_post_of_the_agent",
    ],
    [
      "the reply was deleted",
      [root, question],
      { deleted: ["2.0"] },
      "reply_not_in_thread",
    ],
    [
      "a bot posted the reply",
      [root, question, { ...answer, botId: "B0APP" }],
      {},
      "reply_not_in_thread",
    ],
    [
      "the thread goes past one page",
      [root, question, answer],
      { nextCursor: "n" },
      "thread_not_read_whole",
    ],
    ["the agent wrote nothing", [root, answer], {}, "no_post_of_the_agent"],
    ["it starts the thread", [root], { ts: "1.0" }, "thread_not_read_whole"],
  ])("nothing, and why, when %s", async (_when, messages, options, why) => {
    expect(await lookFor(messages, options)).toBe(why);
  });
});

describe("an answer handed to the inbox", () => {
  const recorded = async (reply: SlackThreadMessage) => {
    const events: Record<string, unknown>[] = [];
    await recordQuestionAnswer(
      {
        record: (async (event: Record<string, unknown>) => {
          events.push(event);
        }) as never,
      },
      {
        workspaceId: "ws",
        agentId: "agent",
        slackAppId: "sa",
        appId: "A1",
        teamId: "T1",
        channelId: "C1",
        threadTs: "1.0",
        botUserId: BOT,
      },
      {
        question: question.text,
        reply,
        posts: [
          { ts: "1761300000.000100", own: false, text: root.text },
          { ts: "1761300001.000100", own: true, text: question.text },
        ],
      },
    );
    return events;
  };
  const reply = { ...answer, ts: "1761300005.123456" };

  test("is its writer's mention of the agent, one of a person for a question", async () => {
    const [event] = await recorded(reply);
    expect(event).toMatchObject({
      eventId: `answer:agent:C1:1761300001.000100:${ASKER}`,
      eventType: "app_mention",
      eventTime: new Date(1761300005123),
      conversationKey: "sa:C1:1.0",
      payload: {
        team_id: "T1",
        api_app_id: "A1",
        event: {
          type: "app_mention",
          channel: "C1",
          user: ASKER,
          text: `<@${BOT}> acme/web`,
          ts: reply.ts,
          thread_ts: "1.0",
        },
      },
    });
    const { answered } = (
      event as { payload: { event: { answered: unknown } } }
    ).payload.event;
    expect(slackAnsweredSchema.parse(answered).posts).toHaveLength(2);
  });
});

describe("what a turn reads of an answer", () => {
  const posts = [
    {
      ts: "1.0",
      own: false,
      text: "every morning at 10\nlook at CI &amp; issues",
      files: [{ id: "F1", name: null }],
    },
    { ts: "1.5", own: true, text: question.text },
  ];

  test("its words, then the request in its writer's words and the question", () => {
    const text = slackMessageAbout("acme/web", {
      user: ASKER,
      answered: { posts },
    });
    expect(text.startsWith("acme/web\n\nThis answers what you asked")).toBe(
      true,
    );
    expect(text).toEndWith(
      "They wrote:\n> every morning at 10\n> look at CI & issues\n\nYou asked back:\n> Which repository should I look at?",
    );
  });

  test("a long exchange is cut to what a turn takes, the answer whole", () => {
    const text = slackMessageAbout("acme/web", {
      user: ASKER,
      answered: {
        posts: [
          {
            ts: "1.0",
            own: false,
            text: "\u{1F600}".repeat(CONVERSATION_TURN_TEXT_MAX),
          },
          ...posts.slice(1),
        ],
      },
    });
    expect(text.length).toBeLessThanOrEqual(CONVERSATION_TURN_TEXT_MAX);
    expect(text).toStartWith("acme/web\n\n");
    expect(text).toEndWith("\n> …");
    expect(text).not.toMatch(/[\u{D800}-\u{DFFF}]/u);
  });

  test.each([
    ["nothing cut", "Which repository?\nI can also tidy the old ones.", 1],
    ["cut in the question", "word ".repeat(CONVERSATION_TURN_TEXT_MAX), 1],
    ["cut before the question", "Which repository?", 5_000],
  ])(
    "its writer's words are their posts and none of the agent's, %s",
    (_what, asked, times) => {
      const said = "look at CI &amp; issues\r\n\r\n> as before ".repeat(times);
      const about = {
        user: ASKER,
        answered: {
          posts: [
            { ts: "1.0", own: false, text: said },
            { ts: "1.5", own: true, text: asked },
          ],
        },
      };
      const text = slackMessageAbout("acme/web\n\nsoon", about);
      const { firstAskedTs, parts, asks } = slackAboutSubject(
        "acme/web\n\nsoon",
        { ...about, ts: "2.0" },
      );
      expect(firstAskedTs).toBe("1.0");
      // Each post of theirs apart, and none of the agent's.
      expect(asks?.map(({ ts }) => ts)).toEqual(["1.0", "2.0"]);
      const [first, own] = (asks ?? []).map(({ at, end }) =>
        text.slice(at, end),
      );
      expect(own).toBe("acme/web\n\nsoon");
      expect(first).toStartWith("> look at CI & issues\n> \n> > as before");
      const words = askedWordsOf(text, parts);
      const whole = said.replaceAll("&amp;", "&").replaceAll("\r\n", "\n");
      expect(words.text).toEndWith("\n\nacme/web\n\nsoon");
      expect(whole).toStartWith(
        words.text.slice(0, -"\n\nacme/web\n\nsoon".length),
      );
      expect(asked).toStartWith(words.askedBack ?? "");
      if (times === 1) expect(words.text).toStartWith(whole);
      expect(words.askedBack === undefined).toBe(times > 1);
      expect(slackMessageToWork("acme/web\n\nsoon", about)).toBe(words.text);
    },
  );

  test("what is left of a deleted exchange is told as that", () => {
    const text = slackMessageAbout("acme/web", {
      user: ASKER,
      answered: { posts: posts.slice(1) },
    });
    expect(text).toContain("the rest was deleted.\n\nYou asked back:\n> Which");
  });

  test("a message about nothing is its words", () => {
    expect(slackMessageAbout("hi", { user: ASKER })).toBe("hi");
    expect(slackPostsAbout({ user: ASKER })).toEqual([]);
  });

  test("the writer's posts of it go with the turn, the agent's own do not", () => {
    expect(slackPostsAbout({ user: ASKER, answered: { posts } })).toEqual([
      { ts: "1.0", slackUserId: ASKER, files: [{ id: "F1", name: null }] },
    ]);
  });
});
