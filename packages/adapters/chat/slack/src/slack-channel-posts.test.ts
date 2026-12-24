import { describe, expect, test } from "bun:test";
import type { SlackUnheardReason } from "@werft-ai/contracts";
import { createSlackChannelPosts } from "./slack-channel-posts.ts";
import {
  SlackApiError,
  type SlackChannelMessage,
  type SlackFoundMessage,
  SlackRateLimitedError,
} from "./slack-config-api.ts";

const SECRET_WORDS = "the words of a post";

function setup() {
  const state = {
    bot: "bot" as string | null,
    messages: [] as SlackChannelMessage[],
    more: false,
    unheard: {} as Record<string, SlackUnheardReason>,
    fails: null as Error | null,
    lists: 0,
    found: [] as SlackFoundMessage[],
  };
  const asked: unknown[] = [];
  const warned: unknown[] = [];
  const reader = createSlackChannelPosts({
    slack: {
      async channelAbout() {
        return { name: "support", topic: "", purpose: "" };
      },
      async channelHistory(_bot, input) {
        asked.push(input);
        if (state.fails) throw state.fails;
        return { messages: state.messages, more: state.more };
      },
      async listChannels() {
        state.lists += 1;
        if (state.fails) throw state.fails;
        return {
          channels: [
            {
              id: "C2",
              name: "고객문의",
              is_private: false,
              is_member: true,
            },
          ],
          nextCursor: null,
        };
      },
      async searchPublicMessages(_bot, input) {
        asked.push(input);
        if (state.fails) throw state.fails;
        return state.found;
      },
      botUserOf: (_bot, botId) =>
        botId === "BSILENT"
          ? Promise.reject(new Error("socket closed"))
          : Promise.resolve(`U${botId.slice(1)}`),
    } as Parameters<typeof createSlackChannelPosts>[0]["slack"],
    audience: {
      authorUnheardReason: async ({ slackUserId }) =>
        state.unheard[slackUserId] ?? null,
    },
    botToken: async () => state.bot,
    logger: { warn: (...said) => warned.push(said) },
  });
  const agent = { workspaceId: "w-1", agentId: "agent-1" };
  return {
    state,
    asked,
    warned,
    named: (name: string) => reader.channelIdOf({ ...agent, name }),
    posts: () =>
      reader.posts({
        ...agent,
        teamId: "T1",
        channelId: "C2",
        after: "100.000000",
        before: "900.000000",
        size: 50,
      }),
    search: (channelId: string | null = null) =>
      reader.search({
        ...agent,
        teamId: "T1",
        pass: PASS,
        query: "login",
        channelId,
      }),
  };
}

const PASS = "mock-action-of-the-call";
const found = (
  channelId: string,
  user: string,
  values: Partial<SlackFoundMessage> = {},
): SlackFoundMessage => ({
  teamId: "T1",
  channelId,
  channelName: channelId.toLowerCase(),
  ts: "200.000000",
  user,
  text: SECRET_WORDS,
  ...values,
});

const said = (ts: string, user: string, text = SECRET_WORDS) => ({
  ts,
  user,
  text,
});

describe("a channel's posts read for a turn", () => {
  test("come oldest first, within the period asked for", async () => {
    const s = setup();
    s.state.messages = [said("300.000000", "U2"), said("200.000000", "U1")];
    expect(await s.posts()).toEqual({
      outcome: "read",
      name: "support",
      posts: [
        {
          ts: "200.000000",
          author: { kind: "person", slackUserId: "U1" },
          text: SECRET_WORDS,
        },
        {
          ts: "300.000000",
          author: { kind: "person", slackUserId: "U2" },
          text: SECRET_WORDS,
        },
      ],
      withheld: 0,
      earlierBefore: null,
    });
    expect(s.asked).toEqual([
      {
        channelId: "C2",
        oldest: "100.000000",
        latest: "900.000000",
        limit: 50,
      },
    ]);
  });

  test("[보안] leave out a guest's, a stranger's and one whose author could not be told", async () => {
    const s = setup();
    s.state.messages = [
      said("500.000000", "U1"),
      said("400.000000", "UGUEST"),
      said("300.000000", "USTRANGER"),
      said("200.000000", "UUNKNOWN"),
    ];
    s.state.unheard = {
      UGUEST: "guest_author",
      USTRANGER: "external_author",
      UUNKNOWN: "audience_unconfirmed",
    };
    s.state.more = true;
    expect(await s.posts()).toMatchObject({
      posts: [{ ts: "500.000000" }],
      withheld: 3,
      // Where to go on is past the last one looked at, shown or not.
      earlierBefore: "200.000000",
    });
  });

  test("[보안] name the bot an app wrote as, and leave out one whose own user could not be told", async () => {
    const s = setup();
    s.state.messages = [
      { ...said("400.000000", "UCI"), botId: "BCI" },
      { ...said("300.000000", "U1"), botId: "BSILENT" },
      { ...said("200.000000", "UGUEST"), botId: "BCI" },
    ];
    s.state.unheard = { UGUEST: "guest_author" };
    expect(await s.posts()).toMatchObject({
      posts: [
        {
          ts: "400.000000",
          author: { kind: "bot", botId: "BCI", slackUserId: "UCI" },
        },
      ],
      withheld: 2,
    });
  });

  test("are not read when Slack refuses or holds back, and the log says nothing of a post", async () => {
    const s = setup();
    s.state.messages = [said("200.000000", "U1")];
    for (const error of [
      new SlackApiError("conversations.history", "not_in_channel", true),
      new SlackRateLimitedError("conversations.history", 30),
      new Error("socket closed"),
    ]) {
      s.state.fails = error;
      expect(await s.posts()).toEqual({ outcome: "unavailable" });
    }
    expect(s.warned).toHaveLength(3);
    // Slack's own refusal is named in the log; nothing else has a code.
    expect(s.warned[0]).toContainEqual(
      expect.objectContaining({ slack_error: "not_in_channel" }),
    );
    expect(JSON.stringify(s.warned[2])).not.toContain("slack_error");
    expect(JSON.stringify(s.warned)).not.toContain(SECRET_WORDS);
    s.state.fails = null;
    s.state.bot = null;
    expect(await s.posts()).toEqual({ outcome: "unavailable" });
  });
});

describe("posts a search of the public channels finds", () => {
  test("come in Slack's order, each with its channel, those the agent is not in too", async () => {
    const s = setup();
    s.state.found = [found("C3", "U1"), found("C2", "U2")];
    expect(await s.search()).toMatchObject({
      outcome: "found",
      posts: [
        {
          channel: { id: "C3", name: "c3" },
          author: { kind: "person", slackUserId: "U1" },
          text: SECRET_WORDS,
        },
        { channel: { id: "C2", name: "c2" } },
      ],
    });
    expect(s.asked).toEqual([{ query: "login", pass: PASS }]);
  });

  test("are asked for in one channel when the turn named it", async () => {
    const s = setup();
    await s.search("C2");
    expect(s.asked).toEqual([{ query: "login in:<#C2>", pass: PASS }]);
  });

  test("[보안] leave out another organization's, a guest's, a stranger's and one whose author could not be told", async () => {
    const s = setup();
    s.state.found = [
      found("C3", "U1", { teamId: "T9" }),
      found("C3", "UGUEST"),
      found("C3", "USTRANGER"),
      found("C3", "UUNKNOWN"),
      found("C3", "U1", { text: "the one left" }),
    ];
    s.state.unheard = {
      UGUEST: "guest_author",
      USTRANGER: "external_author",
      UUNKNOWN: "audience_unconfirmed",
    };
    expect(await s.search()).toMatchObject({
      posts: [{ text: "the one left" }],
    });
  });

  // Who wrote a found post is kept nowhere: the turn's work is taken to be of
  // people and bots inside, so none other may be among what is found.
  test("[보안] an app's is left out as a person's is when it was written as someone Slack does not say is inside", async () => {
    const s = setup();
    const { user: _, ...nobodys } = found("C3", "", { text: "a bot's own" });
    const byApp = { subtype: "bot_message" };
    s.state.found = [
      found("C3", "UGUEST", byApp),
      found("C3", "UUNKNOWN", byApp),
      { ...nobodys, ...byApp },
      { ...nobodys, text: "no one's" },
      found("C3", "U1", { ...byApp, text: "a member's app" }),
    ];
    s.state.unheard = {
      UGUEST: "guest_author",
      UUNKNOWN: "audience_unconfirmed",
    };
    const read = await s.search();
    expect(
      read.outcome === "found" &&
        read.posts.map(({ text, author }) => [text, author.kind]),
    ).toEqual([
      ["a bot's own", "bot"],
      ["a member's app", "person"],
    ]);
  });

  test("[보안] a refusal says which it was, and the log neither the query, the pass nor a post", async () => {
    const s = setup();
    const refusal = (code: string) =>
      new SlackApiError("assistant.search.context", code, true);
    const outcomes = [];
    for (const error of [
      refusal("missing_scope"),
      refusal("invalid_action_token"),
      new SlackRateLimitedError("assistant.search.context", 30),
      refusal("internal_error"),
      new Error("socket closed"),
    ]) {
      s.state.fails = error;
      outcomes.push((await s.search()).outcome);
    }
    expect(outcomes).toEqual([
      "off",
      "expired",
      "rate_limited",
      "unavailable",
      "unavailable",
    ]);
    const logged = JSON.stringify(s.warned);
    for (const word of ["login", PASS, SECRET_WORDS]) {
      expect(logged).not.toContain(word);
    }
    s.state.fails = null;
    s.state.bot = null;
    expect((await s.search()).outcome).toBe("unavailable");
  });
});

describe("a channel by the name a person calls it", () => {
  test("is found with or without its #, typed on a Mac or not, from one list", async () => {
    const s = setup();
    for (const name of ["고객문의", "#고객문의", "고객문의".normalize("NFD")]) {
      expect(await s.named(name)).toBe("C2");
    }
    expect(await s.named("고객")).toBeNull();
    expect(s.state.lists).toBe(1);
  });

  test("is not known while Slack does not say", async () => {
    const s = setup();
    s.state.fails = new SlackRateLimitedError("conversations.list", 30);
    expect(await s.named("고객문의")).toBe("unavailable");
  });
});
