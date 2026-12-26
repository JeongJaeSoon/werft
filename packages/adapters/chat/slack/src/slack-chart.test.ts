import { describe, expect, test } from "bun:test";
import { slackOutboxText, slackReplyBlocks } from "./slack-outbox-render.ts";

const TABLE = [
  "| 12월 | 실패 | 재시도 |",
  "| --- | ---: | ---: |",
  "| 7일 | 102 | 90 |",
  "| 10일 | 1,284 | 80% |",
];
const chart = (kind = "bar", table = TABLE, title = "**날짜별 웹훅 실패**") =>
  [
    "모아상점이 71%예요.",
    "",
    `${title} <!-- chart: ${kind} -->`,
    ...table,
  ].join("\n");
type Block = { type: string; title?: string; chart?: Record<string, unknown> };
const blocks = (text: string, guard?: (text: string) => string) =>
  slackReplyBlocks({ text }, guard) as Block[] | null;
const types = (text: string) => blocks(text)?.map(({ type }) => type);

describe("a table asked for as a chart", () => {
  test("is a chart block, its title and columns read off the table", () => {
    const drawn = blocks(chart());
    expect(drawn?.map(({ type }) => type)).toEqual([
      "section",
      "data_visualization",
    ]);
    expect(drawn?.[1]).toEqual({
      type: "data_visualization",
      title: "날짜별 웹훅 실패",
      chart: {
        type: "bar",
        series: [
          {
            name: "실패",
            data: [
              { label: "7일", value: 102 },
              { label: "10일", value: 1284 },
            ],
          },
          {
            name: "재시도",
            data: [
              { label: "7일", value: 90 },
              { label: "10일", value: 80 },
            ],
          },
        ],
        axis_config: { categories: ["7일", "10일"], x_label: "12월" },
      },
    });
    // The title is the chart's own, so it is not said twice.
    expect(JSON.stringify(drawn?.[0])).not.toContain("날짜별");
  });

  test("a blank line under the title, or a heading, asks the same", () => {
    const [head, ...rest] = TABLE;
    const text = `### 실패 <!-- chart: line -->\n\n${[head, ...rest].join("\n")}`;
    expect(blocks(text)).toMatchObject([
      { type: "data_visualization", title: "실패", chart: { type: "line" } },
    ]);
  });

  test("a pie takes one column of numbers over zero", () => {
    const pie = (value: string) =>
      chart("pie", ["| 상점 | 실패 |", "| - | - |", `| 모아 | ${value} |`]);
    expect(blocks(pie("3"))?.[1]).toMatchObject({
      chart: { type: "pie", segments: [{ label: "모아", value: 3 }] },
    });
    expect(types(pie("0"))).toEqual(["section", "table"]);
    expect(types(chart("pie"))).toEqual(["section", "table"]);
  });

  test("two charts and a table fit one message; a third chart is a table", () => {
    expect(types([chart(), chart(), TABLE.join("\n")].join("\n\n"))).toEqual([
      "section",
      "data_visualization",
      "section",
      "data_visualization",
      "table",
    ]);
    expect(types([chart(), chart(), chart()].join("\n\n"))?.at(-1)).toBe(
      "table",
    );
  });
});

describe("what a chart cannot take is said in words", () => {
  const row = (label: string, value = "1") => `| ${label} | ${value} | 1 |`;
  const with_ = (...rows: string[]) => [...TABLE.slice(0, 2), ...rows];
  test.each([
    ["a word for a number", with_(row("7일", "많음"))],
    ["an empty cell", with_(row("7일", ""))],
    ["the same label twice", with_(row("7일"), row("7일"))],
    ["a label over the limit", with_(row("가".repeat(21)))],
    [
      "over twenty points",
      with_(...Array.from({ length: 21 }, (_, n) => row(`${n}`))),
    ],
  ])("%s", (_name, table) => {
    const text = chart("bar", table);
    expect(types(text)).toEqual(["section", "table"]);
    // The title stays over the table, and the mark is nowhere.
    expect(JSON.stringify(blocks(text))).toContain("*날짜별 웹훅 실패*");
    expect(JSON.stringify(blocks(text))).not.toContain("chart:");
  });

  test("at the limits it is still a chart", () => {
    const table = with_(
      ...Array.from({ length: 20 }, (_, n) => row(`${n}`.padStart(20, "가"))),
    );
    expect(types(chart("area", table, "가".repeat(50)))).toContain(
      "data_visualization",
    );
    expect(types(chart("area", table, "가".repeat(51)))).toContain("table");
    expect(types(chart("radar"))).toContain("table");
  });

  test("the plain text says the title and every number", () => {
    const text = slackOutboxText({ text: chart() });
    expect(text).toContain("*날짜별 웹훅 실패*");
    expect(text).toContain("*10일* — 실패: 1,284 · 재시도: 80%");
    expect(text).not.toContain("chart:");
  });

  test("a mark over no table is left out", () => {
    expect(slackOutboxText({ text: "a <!-- chart: bar -->\nb" })).toBe("a\nb");
  });
});

test("every word of a chart passes the guard, and one it empties sends the words instead", () => {
  const hide = (word: string) => (text: string) => text.replaceAll(word, "***");
  for (const word of ["날짜별", "7일", "재시도", "12월"]) {
    expect(JSON.stringify(blocks(chart(), hide(word)))).not.toContain(word);
  }
  expect(blocks(chart(), (text) => text.replaceAll(/\d+일/g, "#"))).toBeNull();
});
