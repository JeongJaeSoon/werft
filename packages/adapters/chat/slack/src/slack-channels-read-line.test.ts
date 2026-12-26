import { describe, expect, test } from "bun:test";
import type { AnswerChannelsRead } from "@werft-ai/contracts";
import { slackAiLabelSuffix } from "./slack-ai-label.ts";
import {
  slackChannelsReadLine,
  slackMadeFromSearchLine,
} from "./slack-channels-read-line.ts";
import {
  slackOutboxAiLabel,
  slackOutboxPresentation,
} from "./slack-outbox-render.ts";

const channel = (id: string) => ({ id, name: null });
const both: AnswerChannelsRead = {
  history: [{ ...channel("C1"), days: 7 }],
  search: [channel("C2"), channel("C3")],
};

describe("the line of the channels an answer was made from", () => {
  test("links each channel, in the reader's language", () => {
    expect(slackChannelsReadLine(both, "ko")).toBe(
      "읽은 곳: <#C1>(지난 7일) · 검색으로 찾음: <#C2>, <#C3>",
    );
    expect(slackChannelsReadLine(both, "en")).toBe(
      "Read: <#C1> (last 7 days) · Found by search: <#C2>, <#C3>",
    );
    expect(slackChannelsReadLine(both, "ja")).toBe(
      "読んだ場所: <#C1>(過去7日間) · 検索で見つけた場所: <#C2>、<#C3>",
    );
  });

  test("ends what a search found with the day it did, in the reader's language", () => {
    const found = { ...both, found_at: "2026-12-03T04:12:00.000Z" };
    const seconds = Date.parse(found.found_at) / 1_000;
    for (const [locale, day] of [
      ["ko", "12월 3일"],
      ["en", "Dec 3"],
      ["ja", "12月3日"],
    ] as const) {
      expect(slackChannelsReadLine(found, locale)).toBe(
        `${slackChannelsReadLine(both, locale)} (<!date^${seconds}^{date_short}|${day}>)`,
      );
    }
  });

  test("of an earlier search in the conversation it says that, for an answer and a routine alike", () => {
    const earlier = {
      ...both,
      history: [],
      found_at: "2026-12-03T04:12:00.000Z",
      in_conversation: true as const,
    };
    for (const [locale, words] of [
      ["ko", "검색한 대화에서 만듦, 찾은 곳: <#C2>, <#C3> ("],
      [
        "en",
        "Made in a conversation where search found posts in: <#C2>, <#C3> (",
      ],
      ["ja", "検索した会話で作成、見つけた場所: <#C2>、<#C3> ("],
    ] as const) {
      const line = slackChannelsReadLine(earlier, locale);
      expect(line).toStartWith(words);
      expect(slackMadeFromSearchLine(earlier, locale)).toBe(line);
    }
  });

  test("names three of each kind and counts the rest", () => {
    const search = ["C1", "C2", "C3", "C4", "C5"].map(channel);
    const line = (count: number, locale: "ko" | "en" | "ja") =>
      slackChannelsReadLine(
        { history: [], search: search.slice(0, count) },
        locale,
      );
    expect(line(3, "ko")).toBe("검색으로 찾음: <#C1>, <#C2>, <#C3>");
    expect(line(5, "ko")).toBe("검색으로 찾음: <#C1>, <#C2>, <#C3> 외 2곳");
    expect(line(5, "en")).toEndWith("<#C3> and 2 more");
    expect(line(5, "ja")).toEndWith("<#C3> ほか2か所");
  });
});

describe("an answer posted with the line", () => {
  const reply = (text: string, channels_read?: AnswerChannelsRead) => ({
    kind: "conversation_reply" as const,
    body: {
      text,
      locale: "ko" as const,
      ...(channels_read === undefined ? {} : { channels_read }),
    },
  });
  const blocksOf = (claim: ReturnType<typeof reply>) => {
    const shown = slackOutboxPresentation(
      claim,
      undefined,
      slackOutboxAiLabel(claim, undefined),
    );
    if (shown.kind !== "blocks") throw new Error(shown.kind);
    return shown.blocks as {
      type: string;
      elements?: { text: string }[];
    }[];
  };

  test("carries it apart from the answer's own words, even when those imitate it", () => {
    const imitated = "읽은 곳: <#C9>(지난 7일)";
    const blocks = blocksOf(reply(`It works.\n\n${imitated}`, both));
    expect(blocks.map(({ type }) => type)).toEqual([
      "section",
      "context",
      "context",
    ]);
    expect(blocks[1]?.elements?.[0]?.text).toBe(
      slackChannelsReadLine(both, "ko"),
    );
  });

  test("has none when no other channel was read, whatever its words say", () => {
    const blocks = blocksOf(reply("읽은 곳: <#C9>(지난 7일)"));
    expect(blocks.map(({ type }) => type)).toEqual(["section", "context"]);
  });

  test("sent as plain text it still ends with the line", () => {
    const claim = reply("It works.", both);
    expect(slackAiLabelSuffix("ko", slackOutboxAiLabel(claim, undefined))).toBe(
      `\n\n${slackChannelsReadLine(both, "ko")}\nAI 에이전트 · Werft`,
    );
  });

  test("never makes more blocks than a message holds", () => {
    for (let paragraphs = 44; paragraphs <= 52; paragraphs += 1) {
      const claim = reply(
        Array.from({ length: paragraphs }, () => "x".repeat(2_990)).join(
          "\n\n",
        ),
        both,
      );
      const shown = slackOutboxPresentation(
        claim,
        undefined,
        slackOutboxAiLabel(claim, undefined),
      );
      if (shown.kind === "blocks") {
        expect(shown.blocks.length).toBeLessThanOrEqual(50);
      }
    }
  });
});
