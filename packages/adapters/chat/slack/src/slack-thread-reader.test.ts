import { describe, expect, test } from "bun:test";
import type {
  SlackChannelSharing,
  SlackUnheardReason,
} from "@werft-ai/contracts";
import {
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationToolTurn,
  createConversationReadTools,
  createThreadPostTexts,
  type PostWriter,
  READ_TOOL_DATA_NOTE,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import { createSlackAudience } from "./slack-audience.ts";
import {
  createSlackBotApi,
  SlackApiError,
  SlackRateLimitedError,
  type SlackThreadMessage,
} from "./slack-config-api.ts";
import {
  createSlackRoutineThreadFinder,
  createSlackThreadReader,
  readOwnEarlierPosts,
} from "./slack-thread-reader.ts";
import { fakeSlackValue } from "./testing/slack-fakes.ts";

const BOT = `xoxb-${crypto.randomUUID()}`;
const thread = { teamId: "T0ACME", channelId: "C0OPS", ts: "100.0" };
const asked = {
  workspaceId: "w-1",
  agentId: "agent-1",
  thread,
  limit: 50,
};

describe("what a person wrote before a post of theirs in its thread", () => {
  const at = {
    channelId: "C0OPS",
    threadTs: "100.0",
    ts: "100.9",
    slackUserId: "U0MINJI",
  };
  const post = (ts: string, over: Partial<SlackThreadMessage> = {}) =>
    ({
      ts,
      user: "U0MINJI",
      text: `said ${ts}`,
      ...over,
    }) as SlackThreadMessage;
  const read = (...pages: SlackThreadMessage[][]) =>
    readOwnEarlierPosts(
      {
        threadReplies: async (_token, input) => {
          const page = Number(input.cursor ?? 0);
          return {
            messages: pages[page] ?? [],
            nextCursor: page + 1 < pages.length ? String(page + 1) : null,
          };
        },
      } as Parameters<typeof readOwnEarlierPosts>[0],
      BOT,
      at,
    );

  test("is theirs alone: no other person's, no bot's and no agent's answer", async () => {
    expect(
      await read([
        post("100.0"),
        post("100.1", { user: "U0OTHER" }),
        post("100.2", { user: "U0AGENT", botId: "B0AGENT" }),
        post("100.3", { botId: "B0APP" }),
        post("100.4", { subtype: "channel_join" }),
        post("100.5"),
      ]),
    ).toEqual([
      { ts: "100.0", text: "said 100.0" },
      { ts: "100.5", text: "said 100.5" },
    ]);
  });

  test("ends before the post itself, and is the latest of them, over the thread's pages", async () => {
    const many = Array.from({ length: 12 }, (_, n) => post(`100.${10 + n}`));
    const found = await read(many.slice(0, 6), [...many.slice(6), post(at.ts)]);
    expect(found.map(({ ts }) => ts)).toEqual(
      many.slice(2).map(({ ts }) => ts),
    );
  });
});

function readerWith(options: {
  sharing?: SlackChannelSharing | null;
  posts?: SlackThreadMessage[] | Error;
  nextCursor?: string;
  unheard?: Record<string, SlackUnheardReason>;
  token?: string | null;
  sharingRefused?: Error;
  /** Each bot's own user; an error is thrown. */
  bots?: Record<string, string | null | Error>;
}) {
  const calls: string[] = [];
  const warned: unknown[] = [];
  const reader = createSlackThreadReader({
    slack: {
      async threadReplies(token, input) {
        calls.push(
          `conversations.replies ${input.channelId} ${input.threadTs} ${input.limit} ${token === BOT}`,
        );
        if (input.oldest !== undefined) calls.push(`oldest ${input.oldest}`);
        if (input.latest !== undefined) calls.push(`latest ${input.latest}`);
        if (input.cursor !== undefined) calls.push(`cursor ${input.cursor}`);
        if (options.posts instanceof Error) throw options.posts;
        return {
          messages: options.posts ?? [],
          nextCursor: options.nextCursor ?? null,
        };
      },
      async botUserOf(_token, botId) {
        calls.push(`bot ${botId}`);
        const user = options.bots?.[botId] ?? null;
        if (user instanceof Error) throw user;
        return user;
      },
    },
    audience: {
      async channelSharing(question) {
        calls.push(`sharing ${question.channelId}`);
        if (options.sharingRefused) {
          question.failed?.(options.sharingRefused);
          return null;
        }
        return options.sharing === undefined ? "internal" : options.sharing;
      },
      async authorUnheardReason(question) {
        calls.push(`author ${question.slackUserId} ${question.teamId}`);
        return options.unheard?.[question.slackUserId] ?? null;
      },
    },
    botToken: async () => (options.token === undefined ? BOT : options.token),
    logger: { warn: (_message, fields) => warned.push(fields) },
  });
  return { reader, calls, warned };
}

describe("threadReplies", () => {
  test("reads one thread with conversations.replies, the bot's own replies in it as a bot's", async () => {
    const slack = createFakeSlackWebApi();
    const token = fakeSlackValue("xoxb");
    slack.apps.set("A0READER", {
      appId: "A0READER",
      clientId: "1.1",
      clientSecret: fakeSlackValue("client"),
      signingSecret: fakeSlackValue("signing"),
      manifest: {},
      botTokens: [token],
    });
    slack.threads.set("C0OPS/100.000001", [
      { ts: "100.000001", user: "U0ASKER", text: "first" },
      {
        ts: "100.000002",
        subtype: "channel_join",
        user: "U0NEW",
        text: "joined",
      },
    ]);
    const api = createSlackBotApi({
      apiUrl: "http://slack.test/api",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        (await slack.handle(new Request(input, init))) ??
        new Response("not found", { status: 404 })) as typeof fetch,
    });
    await api.postMessage(token, {
      channelId: "C0OPS",
      threadTs: "100.000001",
      text: "the answer",
    });
    const read = await api.threadReplies(token, {
      channelId: "C0OPS",
      threadTs: "100.000001",
      limit: 2,
    });
    expect(read).toEqual({
      messages: [
        { ts: "100.000001", user: "U0ASKER", text: "first" },
        {
          ts: "100.000002",
          user: "U0NEW",
          subtype: "channel_join",
          text: "joined",
        },
      ],
      nextCursor: expect.any(String),
    });
    const after = await api.threadReplies(token, {
      channelId: "C0OPS",
      threadTs: "100.000001",
      limit: 2,
      cursor: read.nextCursor ?? "",
    });
    expect(after).toEqual({
      messages: [
        expect.objectContaining({ text: "the answer", botId: "B0READER" }),
      ],
      nextCursor: null,
    });
    const all = await api.threadReplies(token, {
      channelId: "C0OPS",
      threadTs: "100.000001",
      limit: 50,
    });
    expect(all.messages.at(-1)).toMatchObject({
      text: "the answer",
      botId: "B0READER",
    });
    expect(all.nextCursor).toBeNull();
    slack.rateLimit("conversations.replies", 30);
    await expect(
      api.threadReplies(token, {
        channelId: "C0OPS",
        threadTs: "100.000001",
        limit: 50,
      }),
    ).rejects.toBeInstanceOf(SlackRateLimitedError);
  });
});

describe("createSlackThreadReader", () => {
  test("reads the thread with the agent's bot token; a guest's or a stranger's post, or one with no author, is withheld", async () => {
    const { reader, calls } = readerWith({
      posts: [
        { ts: "100.0", user: "U0ASKER", text: "first" },
        { ts: "101.0", user: "U0GUEST", text: "guest" },
        { ts: "102.0", user: "U0PARTNER", text: "partner" },
        { ts: "103.0", botId: "B0BOT", user: "U0BOTUSER", text: "bot said" },
        { ts: "104.0", subtype: "channel_join", user: "U0NEW", text: "joined" },
        { ts: "105.0", text: "no author" },
        {
          ts: "106.0",
          subtype: "thread_broadcast",
          user: "U0ASKER",
          text: "sent to the channel too",
        },
      ],
      unheard: { U0GUEST: "guest_author", U0PARTNER: "external_author" },
      bots: { B0BOT: "U0BOTUSER" },
    });
    expect(await reader.read(asked)).toEqual({
      outcome: "read",
      messages: [
        {
          ts: "100.0",
          author: { kind: "person", slackUserId: "U0ASKER" },
          text: "first",
        },
        {
          ts: "103.0",
          author: { kind: "bot", botId: "B0BOT", slackUserId: "U0BOTUSER" },
          text: "bot said",
        },
        {
          ts: "106.0",
          author: { kind: "person", slackUserId: "U0ASKER" },
          text: "sent to the channel too",
        },
      ],
      withheld: 3,
    });
    expect(calls).toEqual([
      "sharing C0OPS",
      "conversations.replies C0OPS 100.0 50 true",
      "author U0ASKER T0ACME",
      "author U0GUEST T0ACME",
      "author U0PARTNER T0ACME",
      "bot B0BOT",
      "author U0ASKER T0ACME",
    ]);
  });

  describe("a post through an app", () => {
    const person = { kind: "person", slackUserId: "U0ASKER" } as const;
    const read = async (
      post: Partial<SlackThreadMessage>,
      bots: Record<string, string | null | Error> = { B0APP: "U0APPBOT" },
    ) => {
      const { reader } = readerWith({
        posts: [{ ts: "101.0", text: "hi", ...post }],
        unheard: { U0GUEST: "guest_author", U0PARTNER: "external_author" },
        bots,
      });
      const answer = await reader.read(asked);
      if (answer.outcome !== "read") return answer;
      return {
        authors: answer.messages.map(({ author }) => author),
        withheld: answer.withheld,
      };
    };

    test("is its bot's when the user is the bot's own, or it names none", async () => {
      expect(await read({ botId: "B0APP", user: "U0APPBOT" })).toEqual({
        authors: [{ kind: "bot", botId: "B0APP", slackUserId: "U0APPBOT" }],
        withheld: 0,
      });
      expect(await read({ botId: "B0APP" })).toEqual({
        authors: [{ kind: "bot", botId: "B0APP", slackUserId: undefined }],
        withheld: 0,
      });
      expect(await read({ subtype: "bot_message" })).toEqual({
        authors: [{ kind: "bot", botId: null, slackUserId: undefined }],
        withheld: 0,
      });
    });

    test("is a member's when the user is one", async () => {
      const members = { authors: [person], withheld: 0 };
      expect(await read({ botId: "B0APP", user: "U0ASKER" })).toEqual(members);
      expect(
        await read({ botId: "B0APP", user: "U0ASKER" }, { B0APP: null }),
      ).toEqual(members);
      expect(await read({ subtype: "bot_message", user: "U0ASKER" })).toEqual(
        members,
      );
    });

    test("is withheld when the user is a guest or a stranger", async () => {
      for (const user of ["U0GUEST", "U0PARTNER"]) {
        for (const [post, bots] of [
          [{ botId: "B0APP", user }, undefined],
          [{ botId: "B0APP", user }, { B0APP: null }],
          [{ subtype: "bot_message", user }, undefined],
        ] as const) {
          expect(await read(post, bots)).toEqual({ authors: [], withheld: 1 });
        }
      }
    });

    test("is withheld when Slack does not say whose the bot is; its 429 ends the read", async () => {
      const post = { botId: "B0APP", user: "U0ASKER" };
      expect(
        await read(post, {
          B0APP: new SlackApiError("bots.info", "fatal_error", true),
        }),
      ).toEqual({ authors: [], withheld: 1 });
      expect(
        await read(post, { B0APP: new SlackRateLimitedError("bots.info", 30) }),
      ).toEqual({ outcome: "rate_limited", retryAfterMs: 30_000 });
    });

    test("has its bot asked about once a page", async () => {
      const { reader, calls } = readerWith({
        posts: ["1.0", "2.0", "3.0"].map((ts) => ({
          ts,
          botId: "B0APP",
          user: "U0APPBOT",
          text: "hi",
        })),
        bots: { B0APP: "U0APPBOT" },
      });
      await reader.read(asked);
      expect(calls.filter((call) => call.startsWith("bot "))).toEqual([
        "bot B0APP",
      ]);
    });
  });

  test("a post is read from Slack's escapes, a person's and a bot's", async () => {
    const { reader } = readerWith({
      posts: [
        { ts: "1.0", user: "U0ASKER", text: "a &amp;&amp; b &amp;lt;" },
        { ts: "2.0", botId: "B0BOT", text: "x &lt; y" },
      ],
    });
    const read = await reader.read(asked);
    expect(read).toMatchObject({
      messages: [{ text: "a && b &lt;" }, { text: "x < y" }],
    });
  });

  test("reads from the ts it is given on, and from the thread's start when given none", async () => {
    const from = readerWith({});
    await from.reader.read({ ...asked, oldest: "100.5" });
    expect(from.calls).toEqual([
      "sharing C0OPS",
      "conversations.replies C0OPS 100.0 50 true",
      "oldest 100.5",
    ]);
    const whole = readerWith({});
    await whole.reader.read(asked);
    expect(whole.calls).toEqual([
      "sharing C0OPS",
      "conversations.replies C0OPS 100.0 50 true",
    ]);
  });

  test("reads up to the ts it is given and from the cursor it is given; a page with more says where it goes on", async () => {
    const { reader, calls } = readerWith({
      posts: [{ ts: "100.0", user: "U0ASKER", text: "first" }],
      nextCursor: "dXNlcjpVMDYxTkZUVDI=",
    });
    expect(
      await reader.read({
        ...asked,
        oldest: "100.0",
        latest: "200.0",
        cursor: "page-2",
      }),
    ).toEqual({
      outcome: "read",
      messages: [
        {
          ts: "100.0",
          author: { kind: "person", slackUserId: "U0ASKER" },
          text: "first",
        },
      ],
      withheld: 0,
      next: "dXNlcjpVMDYxTkZUVDI=",
    });
    expect(calls).toEqual([
      "sharing C0OPS",
      "conversations.replies C0OPS 100.0 50 true",
      "oldest 100.0",
      "latest 200.0",
      "cursor page-2",
      "author U0ASKER T0ACME",
    ]);
  });

  test("a channel another organization shares, or whose sharing Slack would not tell, is not read", async () => {
    for (const [sharing, outcome] of [
      ["external", "external_shared"],
      [null, "unavailable"],
    ] as const) {
      const { reader, calls } = readerWith({ sharing });
      expect(await reader.read(asked)).toEqual({ outcome });
      expect(calls).toEqual(["sharing C0OPS"]);
    }
    const removed = readerWith({
      sharingRefused: new SlackApiError(
        "conversations.info",
        "channel_not_found",
        true,
      ),
    });
    expect(await removed.reader.read(asked)).toEqual({
      outcome: "unavailable",
      noAccess: true,
    });
  });

  test("a thread Werft holds to be a one-to-one DM is read with no ask whether it is shared; one not held so is asked", async () => {
    const posts = [{ ts: "100.0", user: "U0ME", text: "mine" }];
    const held = readerWith({ sharing: null, posts });
    expect(await held.reader.read({ ...asked, dm: true })).toEqual({
      outcome: "read",
      messages: [
        {
          ts: "100.0",
          author: { kind: "person", slackUserId: "U0ME" },
          text: "mine",
        },
      ],
      withheld: 0,
    });
    expect(held.calls).toEqual([
      "conversations.replies C0OPS 100.0 50 true",
      "author U0ME T0ACME",
    ]);
    for (const dm of [false, undefined]) {
      const unheld = readerWith({ sharing: null, posts });
      expect(
        await unheld.reader.read({
          ...asked,
          ...(dm === undefined ? {} : { dm }),
        }),
      ).toEqual({ outcome: "unavailable" });
      expect(unheld.calls).toEqual(["sharing C0OPS"]);
    }
  });

  test("a 429 says so, with the wait Slack named; another failure, or no bot token, is unavailable", async () => {
    expect(
      await readerWith({
        posts: new SlackRateLimitedError("conversations.replies", 30),
      }).reader.read(asked),
    ).toEqual({ outcome: "rate_limited", retryAfterMs: 30_000 });
    expect(
      await readerWith({
        posts: new SlackRateLimitedError("conversations.replies", 60, false),
      }).reader.read(asked),
    ).toEqual({ outcome: "rate_limited" });
    const failed = readerWith({
      posts: new SlackApiError(
        "conversations.replies",
        "channel_not_found",
        true,
      ),
    });
    expect(await failed.reader.read(asked)).toEqual({
      outcome: "unavailable",
      noAccess: true,
    });
    expect(
      await readerWith({
        posts: new SlackApiError("conversations.replies", "fatal_error", true),
      }).reader.read(asked),
    ).toEqual({ outcome: "unavailable" });
    expect(failed.warned).toEqual([
      {
        event: "slack.thread_read.failed",
        agent_id: "agent-1",
        channel_id: "C0OPS",
        slack_error: "channel_not_found",
      },
    ]);
    const none = readerWith({ token: null });
    expect(await none.reader.read(asked)).toEqual({
      outcome: "unavailable",
      noAccess: true,
    });
    expect(none.calls).toEqual([]);
  });

  test("only an answer from Slack that the channel or token is gone says there is no access", async () => {
    for (const [code, answered, noAccess] of [
      ["token_revoked", true, true],
      ["not_in_channel", true, true],
      ["channel_not_found", false, false],
    ] as const) {
      const { reader } = readerWith({
        posts: new SlackApiError("conversations.replies", code, answered),
      });
      expect({ code, read: await reader.read(asked) }).toEqual({
        code,
        read: {
          outcome: "unavailable",
          ...(noAccess && { noAccess: true }),
        },
      });
    }
  });

  test("a 429 on the audience's own asks, the channel's sharing or an author's kind, says so too", async () => {
    for (const limited of ["conversations.info", "users.info"] as const) {
      const calls: string[] = [];
      const warned: unknown[] = [];
      const reader = createSlackThreadReader({
        slack: {
          async threadReplies() {
            calls.push("conversations.replies");
            return {
              messages: [{ ts: "100.0", user: "U0ASKER", text: "first" }],
              nextCursor: null,
            };
          },
          botUserOf: async () => null,
        },
        audience: createSlackAudience({
          slack: {
            async channelSharing() {
              calls.push("conversations.info");
              if (limited === "conversations.info") {
                throw new SlackRateLimitedError(limited, 30);
              }
              return { sharing: "internal", organizations: [] };
            },
            async userInfo() {
              calls.push("users.info");
              throw new SlackRateLimitedError("users.info", 30);
            },
          },
          bindings: { recordExternalShared: async () => null },
          logger: { warn: (_message, fields) => warned.push(fields) },
        }),
        botToken: async () => BOT,
        logger: { warn: (_message, fields) => warned.push(fields) },
      });
      expect(await reader.read(asked)).toEqual({
        outcome: "rate_limited",
        retryAfterMs: 30_000,
      });
      expect(calls).toEqual(
        limited === "conversations.info"
          ? ["conversations.info"]
          : ["conversations.info", "conversations.replies", "users.info"],
      );
      expect(warned).toEqual([]);
    }
  });
});

describe("a DM topic's Slack posts over the Slack API", () => {
  const DM = { teamId: "T0ACME", channelId: "D0ME", ts: "1765083600.000100" };
  // The i-th second of the thread: my post, then the agent's answer.
  const at = (i: number, fraction: string) =>
    `${1765083600 + i}.${fraction.padStart(6, "0")}`;

  function topic(
    people: number,
    place: typeof DM = DM,
    options: { infoAnswers?: boolean } = {},
  ) {
    const slack = createFakeSlackWebApi({ teamId: "T0ACME" });
    const token = fakeSlackValue("xoxb");
    slack.apps.set("A0DM", {
      appId: "A0DM",
      clientId: "1.1",
      clientSecret: fakeSlackValue("client"),
      signingSecret: fakeSlackValue("signing"),
      manifest: {},
      botTokens: [token],
    });
    slack.threads.set(
      `${place.channelId}/${place.ts}`,
      Array.from({ length: people }, (_, i) => [
        { ts: at(i, "100"), user: "U0ME", text: `mine ${i}` },
        { ts: at(i, "200"), botId: "B0DM", text: `answer ${i}` },
      ]).flat(),
    );
    const api = createSlackBotApi({
      apiUrl: "http://slack.test/api",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        (await slack.handle(new Request(input, init))) ??
        new Response("not found", { status: 404 })) as typeof fetch,
    });
    const warned: unknown[] = [];
    const logger = {
      warn: (_message: string, fields?: Record<string, unknown>) => {
        warned.push(fields);
      },
    };
    const texts = createThreadPostTexts({
      threads: createSlackThreadReader({
        slack: api,
        audience: createSlackAudience({
          // As the demo app's token: im:history but no im:read, so Slack
          // will not say whether a DM, or a private channel, is shared;
          // `infoAnswers`, an app it does tell.
          slack: options.infoAnswers
            ? api
            : {
                ...api,
                channelSharing: () =>
                  Promise.reject(
                    new SlackApiError(
                      "conversations.info",
                      "missing_scope",
                      true,
                    ),
                  ),
              },
          bindings: { recordExternalShared: async () => null },
          logger,
        }),
        botToken: async () => token,
        logger,
      }),
      logger,
    });
    const replies = () =>
      slack.calls.filter((call) => call.method === "conversations.replies");
    const ask = (people: number[], dm = true) =>
      texts
        .texts({
          workspaceId: "w-1",
          agentId: "agent-1",
          thread: place,
          dm,
          posts: people.map((i) => ({
            ts: at(i, "100"),
            sentAt: "2026-12-07T00:00:00.000Z",
          })),
        })
        .then((map) => Object.fromEntries(map));
    return { slack, ask, replies, warned };
  }

  test("Slack will not say whether it is shared: a DM topic's posts are read; a thread not held to be a DM, or a private channel's, is unavailable", async () => {
    const dm = topic(2);
    expect(await dm.ask([0, 1])).toEqual({
      "1765083600.000100": { state: "read", text: "mine 0" },
      "1765083601.000100": { state: "read", text: "mine 1" },
    });
    expect(dm.warned).toEqual([]);

    const unheld = topic(2);
    expect(await unheld.ask([0], false)).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    expect(unheld.replies()).toEqual([]);
    expect(unheld.warned).toEqual([
      {
        event: "slack.audience.unconfirmed",
        method: "conversations.info",
        agent_id: "agent-1",
        channel_id: "D0ME",
        slack_error: "missing_scope",
      },
    ]);

    const secret = topic(2, {
      teamId: "T0ACME",
      channelId: "G0SECRET",
      ts: "1765083600.000100",
    });
    expect(await secret.ask([0], false)).toEqual({
      "1765083600.000100": { state: "unavailable" },
    });
    expect(secret.replies()).toEqual([]);
    expect(secret.warned).toEqual([
      {
        event: "slack.audience.unconfirmed",
        method: "conversations.info",
        agent_id: "agent-1",
        channel_id: "G0SECRET",
        slack_error: "missing_scope",
      },
    ]);
  });

  test("30 posts of mine, each with the agent's answer: every one asked is read, the newest too", async () => {
    const { slack, ask, replies } = topic(30);
    slack.threads.set(
      `${DM.channelId}/${DM.ts}`,
      (slack.threads.get(`${DM.channelId}/${DM.ts}`) ?? []).filter(
        (post) => post.ts !== at(20, "100"),
      ),
    );
    const mine = Array.from({ length: 30 }, (_, i) => i);
    expect(await ask(mine)).toEqual(
      Object.fromEntries(
        mine.map((i) => [
          at(i, "100"),
          i === 20
            ? { state: "deleted" }
            : { state: "read", text: `mine ${i}` },
        ]),
      ),
    );
    expect(replies()).toHaveLength(2);
  });

  test("a topic too long for four pages leaves its newest posts not_loaded; asking of fewer reads them", async () => {
    const { ask, replies } = topic(110);
    const answer = await ask([0, 99, 100, 109]);
    expect(answer).toEqual({
      [at(0, "100")]: { state: "read", text: "mine 0" },
      [at(99, "100")]: { state: "read", text: "mine 99" },
      [at(100, "100")]: { state: "not_loaded" },
      [at(109, "100")]: { state: "not_loaded" },
    });
    expect(replies()).toHaveLength(4);
    expect(await ask([100, 109])).toEqual({
      [at(100, "100")]: { state: "read", text: "mine 100" },
      [at(109, "100")]: { state: "read", text: "mine 109" },
    });
  });

  test("a read of four pages asks the channel's sharing once: one conversations.info, four conversations.replies, one users.info", async () => {
    const { slack, ask } = topic(
      110,
      { teamId: "T0ACME", channelId: "C0ME", ts: "1765083600.000100" },
      { infoAnswers: true },
    );
    await ask([0, 109], false);
    const asked: Record<string, number> = {};
    for (const call of slack.calls) {
      asked[call.method] = (asked[call.method] ?? 0) + 1;
    }
    expect(asked).toEqual({
      "conversations.info": 1,
      "conversations.replies": 4,
      "users.info": 1,
    });
  });

  test("a 429 on the second page leaves every post asked unavailable", async () => {
    const { slack, ask, replies } = topic(30);
    slack.rateLimit("conversations.replies", 30, 1, 1);
    expect(await ask([0, 29])).toEqual({
      [at(0, "100")]: { state: "unavailable" },
      [at(29, "100")]: { state: "unavailable" },
    });
    expect(replies()).toHaveLength(2);
  });
});

describe("a conversation turn's read_thread over the Slack API", () => {
  const TS = "1765083600.000100";

  /** One turn's read_thread, on an app Slack will not tell whether it is shared. */
  async function readThread(
    channelId: string,
    place: ConversationToolTurn["place"],
    more: { ts: string; user: string; botId: string; text: string }[] = [],
  ) {
    const slack = createFakeSlackWebApi({ teamId: "T0ACME" });
    const token = fakeSlackValue("xoxb");
    slack.apps.set("A0TURN", {
      appId: "A0TURN",
      clientId: "1.1",
      clientSecret: fakeSlackValue("client"),
      signingSecret: fakeSlackValue("signing"),
      manifest: {},
      botTokens: [token],
    });
    slack.threads.set(`${channelId}/${TS}`, [
      { ts: TS, user: "U0ME", text: "mine" },
      { ts: "1765083600.000200", botId: "B0TURN", text: "answer" },
      ...more,
    ]);
    slack.users.set("U0GUEST", { isRestricted: true });
    const api = createSlackBotApi({
      apiUrl: "http://slack.test/api",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        (await slack.handle(new Request(input, init))) ??
        new Response("not found", { status: 404 })) as typeof fetch,
    });
    const warned: unknown[] = [];
    const logger = {
      warn: (_message: string, fields?: Record<string, unknown>) => {
        warned.push(fields);
      },
    };
    const turn: ConversationToolTurn = {
      turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
      workspaceId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      conversationId: conversationIdSchema.parse(crypto.randomUUID()),
      topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
      requester: { kind: "slack_user", id: "U0ME" },
      installationId: "install-1",
      place,
      thread: { teamId: "T0ACME", channelId, ts: TS },
    };
    const unused = () => Promise.reject(new Error("not asked here"));
    const writers: PostWriter[] = [];
    const tools = createConversationReadTools({
      store: {
        toolTurn: unused,
        askersOf: unused,
        beganHere: unused,
        goesOnHere: unused,
        askedToStop: unused,
        keepStopAsked: unused,
        threadHoldsTask: unused,
        admit: async () => ({ outcome: "admitted", turn }),
        recordDecision: unused,
        closeThreadReads: unused,
        addDirectSources: async (_turnId, _keys, written = []) => {
          writers.push(...written.map(({ writer }) => writer));
          return true;
        },
        keepUpdatesTold: unused,
        readTooMuch: async () => false,
        markInternalRead: unused,
        markNotesRead: async () => {},
        withheldAmong: async () => [],
        endedTurns: unused,
        openTasks: unused,
        threadTask: unused,
        unseenTasks: unused,
        previousTurn: unused,
        earlierReads: unused,
        channelBinding: unused,
        recordRepositoryRead: unused,
        closeRepositoryReads: unused,
        repositoryReadsClosed: unused,
        tallyRepositoryRead: unused,
        askedAtTop: unused,
      },
      threads: createSlackThreadReader({
        slack: api,
        audience: createSlackAudience({
          slack: {
            ...api,
            channelSharing: () =>
              Promise.reject(
                new SlackApiError("conversations.info", "missing_scope", true),
              ),
          },
          bindings: { recordExternalShared: async () => null },
          logger,
        }),
        botToken: async () => token,
        logger,
      }),
      door: {
        membership: async () => "member",
        slackMembership: async () => "member",
      },
      contexts: { channelSummary: unused, sharing: unused },
      sharingOf: unused,
    });
    const answered = await tools.call({
      runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
      turnId: turn.turnId,
      leaseId: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
      tool: "read_thread",
    });
    return { answered, warned, writers };
  }

  test("a post through an app is kept as its user's, as its bot's when the user is the bot's own, and not when a guest wrote it", async () => {
    const { answered, writers } = await readThread(
      "D0ME",
      { kind: "dm", personUserId: crypto.randomUUID() },
      ["U0ME", "UA0TURNBOT", "U0GUEST"].map((user, i) => ({
        ts: `1765083601.00010${i}`,
        user,
        botId: "BA0TURN",
        text: `by ${user}`,
      })),
    );
    const { messages, withheld } = JSON.parse(
      answered.outcome === "read" ? answered.text : "{}",
    );
    expect(withheld).toBe(1);
    expect(messages.map(({ text }: { text: string }) => text)).toEqual([
      "mine",
      "answer",
      "by U0ME",
      "by UA0TURNBOT",
    ]);
    expect(writers).toEqual([
      { kind: "slack_user", id: "U0ME" },
      { kind: "bot", id: "B0TURN", userId: undefined },
      { kind: "slack_user", id: "U0ME" },
      { kind: "bot", id: "BA0TURN", userId: "UA0TURNBOT" },
    ]);
  });

  test("a DM turn reads its thread's posts; a turn with no DM behind it, or a private channel's, is unavailable", async () => {
    const dm = await readThread("D0ME", {
      kind: "dm",
      personUserId: crypto.randomUUID(),
    });
    expect(dm.answered.outcome).toBe("read");
    expect(
      dm.answered.outcome === "read" ? JSON.parse(dm.answered.text) : null,
    ).toEqual({
      note: READ_TOOL_DATA_NOTE,
      read: "thread",
      messages: [
        {
          ts: "1765083600.000100",
          at: "2025-12-07 05:00 (UTC)",
          author: "U0ME",
          text: "mine",
        },
        {
          ts: "1765083600.000200",
          at: "2025-12-07 05:00 (UTC)",
          author: "bot",
          text: "answer",
        },
      ],
    });
    expect(dm.warned).toEqual([]);

    const unheld = await readThread("D0ME", {
      kind: "channel",
      teamId: "T0ACME",
      channelId: "D0ME",
      private: false,
    });
    expect(unheld.answered).toEqual({
      outcome: "refused",
      reason: "unavailable",
    });
    expect(unheld.warned).toEqual([
      {
        event: "slack.audience.unconfirmed",
        method: "conversations.info",
        agent_id: expect.any(String),
        channel_id: "D0ME",
        slack_error: "missing_scope",
      },
    ]);

    const secret = await readThread("G0SECRET", {
      kind: "channel",
      teamId: "T0ACME",
      channelId: "G0SECRET",
      private: true,
    });
    expect(secret.answered).toEqual({
      outcome: "refused",
      reason: "unavailable",
    });
    expect(secret.warned).toEqual([
      {
        event: "slack.audience.unconfirmed",
        method: "conversations.info",
        agent_id: expect.any(String),
        channel_id: "G0SECRET",
        slack_error: "missing_scope",
      },
    ]);
  });
});

describe("createSlackRoutineThreadFinder", () => {
  const PARENT = "1765083600.000100";
  const REPLY = "1765083601.000100";

  function finderOver(token: string | null = fakeSlackValue("xoxb")) {
    const slack = createFakeSlackWebApi({ teamId: "T0ACME" });
    slack.apps.set("A0RT", {
      appId: "A0RT",
      clientId: "1.1",
      clientSecret: fakeSlackValue("client"),
      signingSecret: fakeSlackValue("signing"),
      manifest: {},
      botTokens: token === null ? [] : [token],
    });
    slack.threads.set(`C0OPS/${PARENT}`, [
      { ts: PARENT, user: "U0ME", text: "the thread" },
      { ts: REPLY, user: "U0ME", text: "a reply" },
    ]);
    const finder = createSlackRoutineThreadFinder({
      slack: createSlackBotApi({
        apiUrl: "http://slack.test/api",
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
          (await slack.handle(new Request(input, init))) ??
          new Response("not found", { status: 404 })) as typeof fetch,
      }),
      botToken: async () => token,
    });
    const find = (channelId: string, threadTs: string) =>
      finder.find({
        workspaceId: "w-1",
        agentId: "agent-1",
        channelId,
        threadTs,
      });
    return { slack, find };
  }

  test("a thread's first message of the channel is found; a ts Slack answers thread_not_found for, or one in another channel, is not", async () => {
    const { find } = finderOver();
    expect([
      await find("C0OPS", PARENT),
      await find("C0OPS", "1765083699.000100"),
      await find("C0OTHER", PARENT),
    ]).toEqual(["found", "not_found", "not_found"]);
  });

  test("a reply's ts is not a thread's: Slack gives the thread's first message for it", async () => {
    const finder = createSlackRoutineThreadFinder({
      slack: {
        threadReplies: async () => ({
          messages: [{ ts: PARENT, user: "U0ME", text: "the thread" }],
          nextCursor: null,
        }),
      },
      botToken: async () => BOT,
    });
    expect(
      await finder.find({
        workspaceId: "w-1",
        agentId: "agent-1",
        channelId: "C0OPS",
        threadTs: REPLY,
      }),
    ).toBe("not_found");
  });

  test("no bot token, a 429 or another refusal is unavailable", async () => {
    const limited = finderOver();
    limited.slack.failures.set("conversations.replies", "ratelimited");
    const refused = finderOver();
    refused.slack.failures.set("conversations.replies", "missing_scope");
    expect([
      await finderOver(null).find("C0OPS", PARENT),
      await limited.find("C0OPS", PARENT),
      await refused.find("C0OPS", PARENT),
    ]).toEqual(["unavailable", "unavailable", "unavailable"]);
  });

  test("a 429 that states its wait hands that wait on", async () => {
    const finder = createSlackRoutineThreadFinder({
      slack: {
        threadReplies: async () => {
          throw new SlackRateLimitedError("conversations.replies", 7);
        },
      },
      botToken: async () => BOT,
    });
    expect(
      await finder.find({
        workspaceId: "w-1",
        agentId: "agent-1",
        channelId: "C0OPS",
        threadTs: PARENT,
      }),
    ).toEqual({ retryAfterSeconds: 7 });
  });

  test("a bot token that cannot be read is unavailable, not a throw", async () => {
    const finder = createSlackRoutineThreadFinder({
      slack: { threadReplies: () => Promise.reject(new Error("not asked")) },
      botToken: () => Promise.reject(new Error("secret store down")),
    });
    expect(
      await finder.find({
        workspaceId: "w-1",
        agentId: "agent-1",
        channelId: "C0OPS",
        threadTs: PARENT,
      }),
    ).toBe("unavailable");
  });
});
