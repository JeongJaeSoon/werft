import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import { asWerftNotice } from "@werft-ai/platform";
import { slackPostAgain } from "./outbox-delivery.ts";
import { SLACK_TEXT_MAX, slackOutboxText } from "./slack-outbox-render.ts";

const ask = (seconds: number) => ({
  at: new Date(seconds * 1000).toISOString(),
  url: `https://slack.com/archives/D0TALK/p${seconds}000100`,
});

const posted = (
  locale: keyof typeof SLACK_NOTICE_MESSAGES,
  asks: ReturnType<typeof ask>[],
) =>
  slackPostAgain(
    {
      kind: "conversation_reply",
      workspaceId: "ws-1",
      channelId: "D0TALK",
      conversationScope: { channelIds: ["D0TALK"], userIds: [] } as never,
      body: asWerftNotice({
        tells: "taskLate",
        text: SLACK_NOTICE_MESSAGES[locale].taskLate,
        locale,
        not_started: asks,
        in_talk: true,
      }),
    },
    null,
    undefined,
  );

test.each([
  ["ko", "이 밖에 480개가 더 있어요."],
  ["ja", "ほかに480件あります。"],
  ["en", "And 480 more."],
] as const)(
  "a post of a great many names the first and says how many more there are, in %s",
  async (locale, more) => {
    const asks = Array.from({ length: 500 }, (_, i) => ask(1_800_000_000 + i));
    const { text, blocks } = await posted(locale, asks);
    expect(
      text.split("\n").filter((line) => line.startsWith("•")),
    ).toHaveLength(20);
    expect(text).toEndWith(`\n${more}`);
    expect(text.length).toBeLessThanOrEqual(SLACK_TEXT_MAX);
    for (const { elements = [] } of blocks as {
      elements?: { text: string }[];
    }[]) {
      for (const shown of elements) {
        expect(shown.text.length).toBeLessThanOrEqual(3_000);
      }
    }
  },
);

test("a text whose last lines alone are over what Slack takes is still made", () => {
  const link_url = `https://example.test/${"a".repeat(SLACK_TEXT_MAX)}`;
  expect(slackOutboxText({ text: "said", link_url })).toContain(link_url);
});

test.each([
  ["ko", "메시지 보기"],
  ["ja", "メッセージを見る"],
  ["en", "View message"],
] as const)(
  "a post of work not begun names each message by its time and link, in %s",
  async (locale, view) => {
    const asks = [ask(1_800_000_000), ask(1_800_050_000)];
    const { text, blocks } = await posted(locale, asks);
    const lines = asks.map(
      ({ at, url }) =>
        `• <!date^${Date.parse(at) / 1000}^{date_short_pretty} {time}|${at}> <${url}|${view}>`,
    );
    const said = `${SLACK_NOTICE_MESSAGES[locale].taskLate}\n\n${lines.join("\n")}`;
    expect(text).toBe(said);
    const [shown] = blocks as [{ elements?: { text: string }[] }];
    expect(shown.elements?.[0]?.text).toEndWith(said);
  },
);
