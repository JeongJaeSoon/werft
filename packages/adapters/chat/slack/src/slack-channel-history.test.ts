import { describe, expect, test } from "bun:test";
import {
  readIntroductionChannel,
  slackPersonMessage,
} from "./slack-channel-history.ts";
import type {
  SlackChannelHistoryApi,
  SlackChannelMessage,
} from "./slack-config-api.ts";

const person = (
  over: Partial<SlackChannelMessage> = {},
): SlackChannelMessage => ({
  ts: "1765000000.000100",
  text: "the deploy failed again",
  user: "U0PERSON",
  ...over,
});

describe("a channel's message as a person's own words", () => {
  test.each<[string, Partial<SlackChannelMessage>, boolean]>([
    ["a person's message", {}, true],
    ["a thread's top message", { threadTs: "1765000000.000100" }, true],
    ["an app's or bot's", { botId: "B0BOT" }, false],
    ["a join Slack posts", { subtype: "channel_join" }, false],
    [
      "a thread reply sent to the channel too",
      { threadTs: "1764000000.000100" },
      false,
    ],
    ["one with no words", { text: "  " }, false],
  ])("%s", (_name, over, kept) => {
    expect(slackPersonMessage(person(over))).toBe(kept);
  });

  test("one with no person", () => {
    const { user: _, ...message } = person();
    expect(slackPersonMessage(message)).toBe(false);
  });
});

describe("reading a channel for its introduction", () => {
  test("asks for the week before the invite, 50 at most, and keeps people's messages oldest first", async () => {
    const asked: unknown[] = [];
    const slack: SlackChannelHistoryApi = {
      async channelAbout(_token, channelId) {
        asked.push(["about", channelId]);
        return { name: "payments", topic: "Card payments", purpose: "" };
      },
      async channelHistory(_token, input) {
        asked.push(["history", input]);
        // Slack answers newest first.
        const messages = [
          person({
            ts: "1765000300.000300",
            user: "U0OTHER",
            text: "who owns the retry job?",
          }),
          person({ ts: "1765000200.000200", botId: "B0BOT" }),
          person({ ts: "1765000100.000100", text: "the deploy failed again" }),
        ];
        return { messages, more: false };
      },
    };
    const read = await readIntroductionChannel(slack, crypto.randomUUID(), {
      channelId: "C0INTRO",
      invitedAt: Date.parse("2026-12-18T00:00:00Z"),
    });
    expect(asked).toEqual([
      ["about", "C0INTRO"],
      [
        "history",
        {
          channelId: "C0INTRO",
          oldest: "1796947200.000000",
          latest: "1797552000.000000",
          limit: 50,
        },
      ],
    ]);
    expect(read).toEqual({
      about: { name: "payments", topic: "Card payments", purpose: "" },
      messages: [
        {
          ts: "1765000100.000100",
          slackUserId: "U0PERSON",
          text: "the deploy failed again",
        },
        {
          ts: "1765000300.000300",
          slackUserId: "U0OTHER",
          text: "who owns the retry job?",
        },
      ],
    });
  });
});
