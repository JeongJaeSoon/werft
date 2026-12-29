import { expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import { asWerftNotice } from "@werft-ai/platform";
import { slackPostAgain } from "./outbox-delivery.ts";

const ask = (seconds: number) => ({
  turn_id: crypto.randomUUID(),
  at: new Date(seconds * 1000).toISOString(),
  url: `https://slack.com/archives/D0TALK/p${seconds}000100`,
});

test.each([
  ["ko", "메시지 보기"],
  ["ja", "メッセージを見る"],
  ["en", "View message"],
] as const)(
  "a post of work not begun names each message by its time and link, in %s",
  async (locale, view) => {
    const asks = [ask(1_800_000_000), ask(1_800_050_000)];
    const { text, blocks } = await slackPostAgain(
      {
        kind: "conversation_reply",
        channelId: "D0TALK",
        conversationScope: {
          channelIds: ["D0TALK"],
          userIds: [],
        } as never,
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
