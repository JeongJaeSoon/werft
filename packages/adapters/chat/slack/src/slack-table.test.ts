import { describe, expect, test } from "bun:test";
import {
  markdownToSlackMrkdwn,
  markdownToSlackParts,
  SLACK_TABLE_MAX,
} from "./slack-mrkdwn.ts";
import { slackOutboxText, slackReplyBlocks } from "./slack-outbox-render.ts";

const table = (rows: number, columns: number, cell = "x") =>
  [
    `|${Array(columns).fill("h").join("|")}|`,
    `|${Array(columns).fill("---").join("|")}|`,
    ...Array(rows).fill(`|${Array(columns).fill(cell).join("|")}|`),
  ].join("\n");

const REPLY = [
  "현재 접근 가능한 저장소는 3개입니다.",
  "",
  "| 저장소 | 상태 | 설명 |",
  "| --- | --- | --- |",
  "| acme/web | 기본 저장소 | 웹 앱 |",
  "| acme/api | 붙일 수 있음 | |",
  "",
  "요청하시면 붙이겠습니다.",
].join("\n");

describe("markdownToSlackParts", () => {
  test("lifts the first table out between its text", () => {
    expect(markdownToSlackParts(REPLY)).toEqual([
      { text: "현재 접근 가능한 저장소는 3개입니다.\n" },
      {
        table: {
          rows: [
            ["저장소", "상태", "설명"],
            ["acme/web", "기본 저장소", "웹 앱"],
            ["acme/api", "붙일 수 있음", "—"],
          ],
        },
      },
      { text: "\n요청하시면 붙이겠습니다." },
    ]);
  });

  test("is null without a table, or when the table is over a limit", () => {
    expect(markdownToSlackParts("no table")).toBeNull();
    expect(markdownToSlackParts(table(SLACK_TABLE_MAX.rows, 2))).toBeNull();
    expect(
      markdownToSlackParts(table(2, SLACK_TABLE_MAX.columns + 1)),
    ).toBeNull();
    expect(
      markdownToSlackParts(table(1, 1, "x".repeat(SLACK_TABLE_MAX.characters))),
    ).toBeNull();
    expect(
      markdownToSlackParts(table(SLACK_TABLE_MAX.rows - 2, 2)),
    ).not.toBeNull();
  });

  test("a sparse table over the limits is not expanded", () => {
    const sparse = `|${"h|".repeat(2_000)}\n|${"-|".repeat(2_000)}\n${"|x|\n".repeat(2_000)}`;
    expect(markdownToSlackParts(sparse)).toBeNull();
  });

  test("leaves a second table to the row list", () => {
    const parts = markdownToSlackParts(`${table(1, 2)}\n\n${table(1, 2, "y")}`);
    expect(parts?.filter((part) => "table" in part)).toHaveLength(1);
    expect(JSON.stringify(parts)).toContain("*y* — h: y");
  });

  test("falls back to the row list text without a code block", () => {
    const text = markdownToSlackMrkdwn(REPLY);
    expect(text).toContain("*acme/web* — 상태: 기본 저장소 · 설명: 웹 앱");
    expect(text).toContain("*acme/api* — 상태: 붙일 수 있음");
    expect(text).not.toContain("```");
  });

  test("a blank cell does not move its neighbour to another column", () => {
    const text = markdownToSlackMrkdwn(
      "| 항목 | Before | After |\n| --- | --- | --- |\n| a | | 10 |\n| b | 10 | |",
    );
    expect(text).toBe("*a* — After: 10\n*b* — Before: 10");
  });
});

describe("slackReplyBlocks", () => {
  const body = { text: REPLY, link_url: "https://console.test/sessions/1" };

  test("text, a table block, text and the link", () => {
    const blocks = slackReplyBlocks(body) as Record<string, unknown>[];
    expect(blocks.map((block) => block.type)).toEqual([
      "section",
      "table",
      "section",
      "section",
    ]);
    expect(blocks[1]).toEqual({
      type: "table",
      column_settings: [
        { is_wrapped: true },
        { is_wrapped: true },
        { is_wrapped: true },
      ],
      rows: [
        ["저장소", "상태", "설명"],
        ["acme/web", "기본 저장소", "웹 앱"],
        ["acme/api", "붙일 수 있음", "—"],
      ].map((row) => row.map((text) => ({ type: "raw_text", text }))),
    });
    expect(JSON.stringify(blocks.at(-1))).toContain("https://console.test");
  });

  test("a Google file's link on its own line is a button in Werft's words, under the table", () => {
    const url = `https://docs.google.com/spreadsheets/d/${crypto.randomUUID()}/edit?gid=0#gid=0`;
    const text = (label: string, to: string) =>
      `수주가 늘었습니다.\n\n${table(1, 2)}\n\n[${label}](${to})\n\n영업팀 24명이 볼 수 있습니다.`;
    const shown = slackReplyBlocks(
      { text: text("승인하기", url), locale: "ko" },
      (said) => said,
    ) as { type: string; elements?: { text: { text: string } }[] }[];
    expect(shown.map((block) => block.type)).toEqual([
      "section",
      "table",
      "section",
      "actions",
      "section",
    ]);
    expect(shown[3]?.elements).toEqual([
      expect.objectContaining({
        type: "button",
        url,
        text: expect.objectContaining({ text: "구글 시트 열기" }),
      }),
    ]);
    // Any other address keeps its link, which shows where it goes.
    for (const other of [
      "https://docs.google.com.example.com/spreadsheets/d/a",
      "https://docs.google.com/forms/d/a",
      "http://docs.google.com/spreadsheets/d/a",
      "https://docs.google.com/spreadsheets/d/a>b",
    ]) {
      const blocks = JSON.stringify(
        slackReplyBlocks({ text: text("a", other) }),
      );
      expect(blocks).not.toContain('"actions"');
    }
    expect(
      slackReplyBlocks({ text: text("a", url) }, (said) =>
        said.replace(/gid=0/g, "***"),
      ),
    ).toBeNull();
    expect(markdownToSlackMrkdwn(text("a", url))).toContain(url);
  });

  test("each Google file of an answer keeps the name it was linked by, over its button", () => {
    const line = (label: string) =>
      `[${label}](https://docs.google.com/spreadsheets/d/${crypto.randomUUID()}/edit)`;
    const shown = (labels: string[]) =>
      (
        slackReplyBlocks({
          text: `지난달 시트입니다.\n\n${labels.map(line).join("\n")}`,
          locale: "ko",
        }) as { type: string; text?: { text: string } }[]
      ).map(({ type, text }) => text?.text.trim().split("\n").at(-1) ?? type);
    expect(shown(["1월 매출", "급여 (비공개)", "Google Sheets plan"])).toEqual([
      "1월 매출",
      "actions",
      "급여 (비공개)",
      "actions",
      "Google Sheets plan",
      "actions",
    ]);
    // A label that only says to open it would be said twice.
    for (const label of [
      "구글 시트 열기",
      "Google 스프레드시트에서 열기",
      "Google Sheets에서 열기",
      "Open in Google Sheets",
      "Google スプレッドシートで開く",
      "Google スプレッドシートを開く",
    ]) {
      expect(shown([label])).toEqual(["지난달 시트입니다.", "actions"]);
    }
  });

  test("is null over the table limit, so the text carries the row list", () => {
    const over = { text: table(SLACK_TABLE_MAX.rows, 2) };
    expect(slackReplyBlocks(over)).toBeNull();
    const text = slackOutboxText(over);
    expect(text).not.toContain("```");
    expect(text.split("\n")).toHaveLength(SLACK_TABLE_MAX.rows);
  });

  test("a line or code block past a section is cut around the table", () => {
    for (const text of [
      `${"x".repeat(3_001)}\n\n${table(1, 2)}`,
      `\`\`\`\n${"code\n".repeat(700)}\`\`\`\n\n${table(1, 2)}`,
    ]) {
      const blocks = slackReplyBlocks({ text }) as {
        type: string;
        text?: { text: string; verbatim?: boolean };
      }[];
      expect(blocks.filter((block) => block.type === "table")).toHaveLength(1);
      for (const block of blocks.filter((b) => b.type === "section")) {
        expect(block.text?.verbatim).toBe(true);
        const text = block.text?.text ?? "";
        expect(text.length).toBeLessThanOrEqual(3_000);
        expect(text.split("```").length % 2).toBe(1);
      }
    }
  });

  test("the text around a table reads no name as a link, and a bare URL stays one", () => {
    const blocks = slackReplyBlocks({
      text: `see #general https://example.com/a\n\n${table(1, 2)}`,
    }) as { type: string; text?: { text: string; verbatim?: boolean } }[];
    expect<unknown>(blocks[0]?.text).toEqual({
      type: "mrkdwn",
      text: "see #general <https://example.com/a>\n",
      verbatim: true,
    });
  });

  test("a first line of exactly the section limit leaves no empty section", () => {
    const blocks = slackReplyBlocks({
      text: `${"z".repeat(3_000)}\nmore\n\n${table(1, 2)}`,
    }) as { type: string; text?: { text: string } }[];
    for (const block of blocks.filter((b) => b.type === "section")) {
      expect(block.text?.text.length ?? 0).toBeGreaterThan(0);
    }
  });

  test("long text around the table is split between lines", () => {
    const line = "y".repeat(100);
    const blocks = slackReplyBlocks({
      text: `${Array(80).fill(line).join("\n")}\n\n${table(1, 2)}`,
    }) as { type: string; text?: { text: string } }[];
    const sections = blocks.filter((block) => block.type === "section");
    expect(sections.length).toBeGreaterThan(1);
    for (const section of sections) {
      expect(section.text?.text.length ?? 0).toBeLessThanOrEqual(3_000);
    }
  });
});
