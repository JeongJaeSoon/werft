import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { markdownToSlackMrkdwn } from "./slack-mrkdwn.ts";
import {
  escapeSlackControls,
  isSafeUrl,
  mapCodeAndText,
} from "./slack-presentation.ts";

const ZW = "\u200B";

const endsInUrl = (text: string) =>
  /\bhttps?:\/\/\S/i.test(text.split(/\s/).at(-1) ?? "");

describe("markdownToSlackMrkdwn", () => {
  test("bold, strikethrough and headings use Slack's single markers", () => {
    expect(markdownToSlackMrkdwn("a **bold** b ~~gone~~ c")).toBe(
      "a *bold* b ~gone~ c",
    );
    expect(markdownToSlackMrkdwn("# Title\n### **Sub** ##\n## C#")).toBe(
      "*Title*\n*Sub*\n*C#*",
    );
  });

  test("a marker touching a letter gets a zero-width space so Slack still formats it", () => {
    expect(markdownToSlackMrkdwn("이 **굵게**는 앞**굵게**")).toBe(
      `이 *굵게*${ZW}는 앞${ZW}*굵게*`,
    );
    expect(markdownToSlackMrkdwn("~~취소~~다")).toBe(`~취소~${ZW}다`);
    expect(markdownToSlackMrkdwn("(**ok**).")).toBe("(*ok*).");
  });

  test.each([
    ["Korean", "앞", "굵게", "뒤"],
    ["Japanese", "前 ", "太字", "後"],
    ["English", "before", "bold", "after"],
  ])(
    "%s: bold is set apart from what follows, unless Slack takes it as it is",
    (_, before, bold, after) => {
      const said = (next: string, marks = "**") =>
        markdownToSlackMrkdwn(`${before} ${marks}${bold}${marks}${next}`);
      for (const next of ["(", "（", "[", "［", "{", "「", "『", "【", "“"]) {
        for (const marks of ["**", "*"]) {
          expect(said(`${next}${after}`, marks)).toBe(
            `${before} *${bold}*${ZW}${next}${after}`,
          );
        }
        expect(said(`${next}${after}`, "~~")).toBe(
          `${before} ~${bold}~${ZW}${next}${after}`,
        );
      }
      for (const next of [after[0], "1", "+", "`x`", "😀"]) {
        expect(said(`${next}`)).toBe(`${before} *${bold}*${ZW}${next}`);
      }
      for (const next of ["", " ", ".", ",", "!", "?", ":", ")", "）", "」"]) {
        expect(said(next)).toBe(`${before} *${bold}*${next}`);
      }
      for (const next of ["。", "、", "！", "？", "…", "”", "/", "-"]) {
        expect(said(next)).toBe(`${before} *${bold}*${next}`);
      }
    },
  );

  test("bold and emphasis that end in a mark still show before Korean, Japanese and Chinese", () => {
    for (const [end, next] of [")」\"'.。!", "는はカ的"]
      .map((all) => [...all])
      .reduce<string[][]>(
        (_, next, __, [ends = []]) =>
          ends.flatMap((end) => next.map((one) => [end, one])),
        [],
      )) {
      expect(markdownToSlackMrkdwn(`이 **가 나${end}**${next}`)).toBe(
        `이 *가 나${end}*${ZW}${next}`,
      );
      expect(markdownToSlackMrkdwn(`이 *가 나${end}*${next}`)).toBe(
        `이 *가 나${end}*${ZW}${next}`,
      );
    }
    expect(markdownToSlackMrkdwn("これは*「重要」*です")).toBe(
      `これは${ZW}*「重要」*${ZW}です`,
    );
    for (const as of [
      "단가*(수량)*할인율",
      "단가*수량(개)*할인율",
      "(2*3)*개수",
      "2 * 3 * 4개",
      "`*가(나)*는`",
      "```\n*가(나)*는\n```",
    ]) {
      expect(markdownToSlackMrkdwn(as)).toBe(as);
    }
  });

  test("links become Slack links; unsafe destinations stay readable", () => {
    expect(markdownToSlackMrkdwn("[예시 링크](https://example.com)")).toBe(
      "<https://example.com|예시 링크>",
    );
    expect(
      markdownToSlackMrkdwn(
        '[wiki](https://en.wikipedia.org/wiki/A_(b) "t") ![img](https://x.test/i.png)',
      ),
    ).toBe(
      "<https://en.wikipedia.org/wiki/A_(b)|wiki> <https://x.test/i.png|img>",
    );
    expect(markdownToSlackMrkdwn("[https://a.test](https://a.test)")).toBe(
      "<https://a.test>",
    );
    expect(markdownToSlackMrkdwn("[x](javascript:alert(1))")).toBe(
      "x (javascript:alert(1))",
    );
    expect(markdownToSlackMrkdwn("[a|b](https://a.test)")).toBe(
      "a|b (https://a.test)",
    );
    expect(markdownToSlackMrkdwn("답은 [링크]()에 있어요")).toBe(
      "답은 링크에 있어요",
    );
  });

  test("lists become bullets, nested by indentation", () => {
    expect(
      markdownToSlackMrkdwn(
        [
          "- one",
          "  - nested",
          "    * deeper",
          "  + back",
          "- two",
          "1. first",
          "   - under first",
          "- [ ] todo",
          "- [x] done",
        ].join("\n"),
      ),
    ).toBe(
      [
        "• one",
        "    ◦ nested",
        "        ▸ deeper",
        "    ◦ back",
        "• two",
        "1. first",
        "    ◦ under first",
        "• ☐ todo",
        "• ☒ done",
      ].join("\n"),
    );
  });

  test("a table becomes one line per row, never a code block", () => {
    expect(
      markdownToSlackMrkdwn(
        [
          "before",
          "| 이름 | **값** |",
          "| :--- | ---: |",
          "| alpha | `1|2` |",
          "| [link](https://a.test) | 한 |",
          "after",
        ].join("\n"),
      ),
    ).toBe(
      [
        "before",
        "*alpha* — 값: `1|2`",
        "*link (https://a.test)* — 값: 한",
        "after",
      ].join("\n"),
    );
  });

  test("code spans and blocks stay as they are; a fence loses only its language", () => {
    const input = [
      "`a**b**c` and `[x](https://a.test)`",
      "```ts",
      'const x = "**not bold**"; // - [y](z)',
      "# not a heading",
      "```",
      "- **브랜치:** `e2e-branch`",
    ].join("\n");
    expect(markdownToSlackMrkdwn(input)).toBe(
      [
        "`a**b**c` and `[x](https://a.test)`",
        "```",
        'const x = "**not bold**"; // - [y](z)',
        "# not a heading",
        "```",
        "• *브랜치:* `e2e-branch`",
      ].join("\n"),
    );
  });

  test("bold may wrap a code span", () => {
    expect(markdownToSlackMrkdwn("**run `x` now**")).toBe("*run `x` now*");
  });

  test("leaves text Slack already reads alone", () => {
    const slack =
      "*bold* _it_ ~s~ <https://a.test|a> > quote\n2 * 3 * 4 snake_case";
    expect(markdownToSlackMrkdwn(slack)).toBe(slack);
  });

  test("the reply from the 4620 capture", () => {
    const reply = [
      "# 변환 확인",
      "",
      "이 문장에는 **굵게** 표시가 들어 있습니다.",
      "",
      "~~취소~~",
      "",
      "[예시 링크](https://example.com)",
      "",
      "- 첫 번째 항목",
      "  - 하위 항목",
      "- 두 번째 항목",
      "",
      "| 이름 | 값 |",
      "| --- | --- |",
      "| alpha | 1 |",
      "",
      "`a**b**c`",
      "",
      "```ts",
      'const text: string = "**not bold**";',
      "```",
      "",
      "- **브랜치:** `e2e-branch`",
    ].join("\n");
    expect(markdownToSlackMrkdwn(reply)).toBe(
      [
        "*변환 확인*",
        "",
        "이 문장에는 *굵게* 표시가 들어 있습니다.",
        "",
        "~취소~",
        "",
        "<https://example.com|예시 링크>",
        "",
        "• 첫 번째 항목",
        "    ◦ 하위 항목",
        "• 두 번째 항목",
        "",
        "*alpha* — 값: 1",
        "",
        "`a**b**c`",
        "",
        "```",
        'const text: string = "**not bold**";',
        "```",
        "",
        "• *브랜치:* `e2e-branch`",
      ].join("\n"),
    );
  });

  test("link destinations and bare URLs keep their characters", () => {
    expect(
      markdownToSlackMrkdwn(
        "[**Open**](https://a.test/a**b**c) https://a.test/x~~y~~z <https://a.test/**k**>",
      ),
    ).toBe(
      "<https://a.test/a**b**c|*Open*> https://a.test/x~~y~~z <https://a.test/**k**>",
    );
    expect(markdownToSlackMrkdwn("# see https://a.test/**x**")).toBe(
      "*see https://a.test/**x***",
    );
  });

  test("double-backtick spans and tilde fences are code too", () => {
    expect(markdownToSlackMrkdwn("`` a **b** `` and ``x`y``")).toBe(
      "`` a **b** `` and ``x`y``",
    );
    expect(markdownToSlackMrkdwn("~~~ts\n**literal**\n~~~\n**after**")).toBe(
      "```\n**literal**\n```\n*after*",
    );
  });

  test("fences inside a fence stay as written", () => {
    const nested = "```md\n~~~\n**x** ``y``\n~~~\n```";
    expect(markdownToSlackMrkdwn(nested)).toBe(
      "```\n~~~\n**x** ``y``\n~~~\n```",
    );
  });

  test("a tilde fence holding a backtick fence stays as written", () => {
    const tilde = "~~~md\n**literal**\n```\nx\n```\n~~~\n**after**";
    expect(markdownToSlackMrkdwn(tilde)).toBe(
      "~~~md\n**literal**\n```\nx\n```\n~~~\n*after*",
    );
  });

  test("a table ends before a quote and keeps its code spans", () => {
    expect(markdownToSlackMrkdwn("| x |\n| --- |\n| ``a`b`` |\n> q | z")).toBe(
      "*``a`b``*\n> q | z",
    );
  });

  test("a list right after a table is not part of it", () => {
    expect(
      markdownToSlackMrkdwn(
        "| Name |\n| --- |\n| Alice |\n- **Note:** choose A | B\n1. Pick A | B",
      ),
    ).toBe("*Alice*\n• *Note:* choose A | B\n1. Pick A | B");
  });

  test("a blank line inside a list keeps the nesting", () => {
    expect(
      markdownToSlackMrkdwn("- a\n\n  - b\n\n  text\n- c\nplain\n  - d"),
    ).toBe("• a\n\n    ◦ b\n\n  text\n• c\nplain\n• d");
  });

  test("leaves text holding the placeholder characters untouched", () => {
    const odd = "\uE000 **x**";
    expect(markdownToSlackMrkdwn(odd)).toBe(odd);
  });

  // Slack finds URLs itself and reads one on to the next space or zero-width
  // space, past a closing backtick, so whatever follows code that ends in a URL
  // must not read as part of it. The text is checked as the outbox sends it,
  // escaped, so a mention or a date link inside code shows as characters.
  test("code keeps its text, shows no control, and no URL in it runs past its end", () => {
    const url = fc.constantFrom(
      "https://a.test/x",
      "HTTPS://a.test",
      "http://egress-proxy:3129/repository/sandbox/.git",
      "https://a.test/a**b**c",
    );
    const word = fc.constantFrom(
      "a",
      "x",
      "이고",
      "뒤",
      "**b**",
      "~~s~~",
      "C#",
      "<",
      "&",
      "<!here>",
      "<@U123>",
      "<!channel>",
      "<!subteam^S1|team>",
      "<!date^1700000000^{date}^https://evil.test|soon>",
      "<!date^1700000000^{date}|soon>",
      "<https://a.test|a>",
    );
    const separator = fc.constantFrom(
      " ",
      ".",
      ",",
      "(",
      ")",
      "\n",
      "\n- ",
      "\n# ",
      "\n1. ",
      "\n> ",
      "**",
      "~~",
    );
    const inner = fc
      .array(fc.oneof(url, word, fc.constant(" ")), {
        minLength: 1,
        maxLength: 4,
      })
      .map((parts) => parts.join(""));
    const inline = fc.oneof(
      inner.map((code) => ({ markdown: `\`${code}\``, code: [code] })),
      inner.map((code) => ({ markdown: `\`\`${code}\`\``, code: [code] })),
    );
    // Spans inside a fence are the fence's text and stay as written. One
    // that ends a line would run into the closing fence, so that closes below.
    const lines = fc
      .array(
        fc.oneof(
          inner,
          inline.map(({ markdown }) => markdown),
        ),
        { minLength: 1, maxLength: 3 },
      )
      .map((body) => body.join("\n"));
    const code = fc.oneof(
      inline,
      fc
        .tuple(fc.constantFrom("", "ts"), lines, fc.boolean())
        .map(([language, body, closeOwnLine]) => ({
          markdown: `\n\`\`\`${language}\n${body}${closeOwnLine || body.endsWith("`") ? "\n" : ""}\`\`\``,
          code: [body],
        })),
      fc.tuple(fc.constantFrom("", "ts"), lines).map(([language, body]) => ({
        markdown: `\n~~~${language}\n${body}\n~~~\n`,
        code: [body],
      })),
      inline.map(({ markdown, code }) => ({
        markdown: `[${markdown}이고](https://b.test)`,
        code,
      })),
      // A blank line ends the table: a later line holding a | would be a row.
      fc
        .tuple(inline, inline)
        .map(([left, right]) => ({
          markdown: `\n| h | g |\n| --- | --- |\n| ${left.markdown} | ${right.markdown} |\n\n`,
          code: [...left.code, ...right.code],
        })),
    );
    const text = fc
      .array(fc.oneof(url, word, separator), { minLength: 1, maxLength: 3 })
      .map((parts) => parts.join(""));
    const reply = fc
      .tuple(text, fc.array(fc.tuple(code, text), { maxLength: 4 }))
      .map(([first, rest]) => {
        let markdown = first;
        const kept: string[] = [];
        for (const [piece, after] of rest) {
          // A URL written as text just before code is not what this guards.
          if (endsInUrl(markdown)) markdown += " ";
          markdown += piece.markdown + after;
          kept.push(...piece.code);
        }
        return { markdown, kept };
      });
    const urlRun = new RegExp(`\\bhttps?://[^\\s${ZW}]+`, "giu");

    assertProperty(
      fc.property(reply, ({ markdown, kept }) => {
        const converted = markdownToSlackMrkdwn(markdown);
        const sent = escapeSlackControls(converted);
        let from = 0;
        for (const code of kept) {
          const at = converted.indexOf(code, from);
          expect({ code, found: at !== -1 }).toEqual({ code, found: true });
          from = at + code.length;
        }
        mapCodeAndText(
          sent,
          (part) => {
            for (const control of part.matchAll(/<([^>]*)>?/g)) {
              const inside = control[1] ?? "";
              expect({
                control: control[0],
                kept:
                  control[0].endsWith(">") &&
                  (isSafeUrl(inside.split("|", 1)[0] ?? "") ||
                    /^!date\^\d+\^[^^|]+\|[^^|]+$/.test(inside)),
              }).toEqual({ control: control[0], kept: true });
            }
            return part;
          },
          (part) => {
            expect(part).not.toMatch(/[<>]/);
            return part;
          },
        );
        for (const run of sent.matchAll(urlRun)) {
          expect(run[0]).not.toMatch(/`[^`\p{P}]/u);
        }
        // Nor does a zero-width space follow code that needs none: only a URL
        // ending the span, with a letter after it, would run on.
        let end = 0;
        mapCodeAndText(
          converted,
          (part) => {
            end += part.length;
            return part;
          },
          (part) => {
            end += part.length;
            if (!part.startsWith("```") && converted[end] === ZW) {
              const next = converted[end + 1];
              expect({
                part,
                needed:
                  endsInUrl(part.slice(1, -1)) &&
                  next !== undefined &&
                  !/[\s\p{P}]/u.test(next),
              }).toEqual({ part, needed: true });
            }
            return part;
          },
        );
      }),
    );
  });

  test("a header cut at its limit inside a code span keeps the span's text", () => {
    const codeHeader = `|a|${"x".repeat(38)}\`code\`|\n|-|-|\n${"|x|y|\n".repeat(100)}`;
    expect(markdownToSlackMrkdwn(codeHeader)).toContain(
      `*x* — ${"x".repeat(38)}co: y`,
    );
  });

  test("any input converts in linear time, within a fixed multiple of its size, and leaks no placeholder", () => {
    const runs = fc
      .array(
        fc
          .tuple(
            fc.constantFrom(
              "**a ",
              "~~a ",
              "# a",
              " ",
              "x",
              "| a |",
              "|-",
              "a|b",
              "|",
              "``x```",
              "~~~x\n",
              "~",
              "\n",
              "|x|\n",
              "h|",
              "-|",
              "`",
              "https://a.test/",
              "a\n",
            ),
            fc.integer({ min: 1, max: 5_000 }),
          )
          .map(([piece, times]) => piece.repeat(times)),
        { minLength: 1, maxLength: 5 },
      )
      .map((parts): [string, number] => {
        const markdown = parts.join("");
        return [markdown, markdown.length * 25];
      });
    // A header cell repeats into every row of a row list, cut to 40
    // characters, so a table grows by at most that much a cell past twice its
    // source.
    const table = fc
      .tuple(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 2, max: 4 }),
        fc.boolean(),
      )
      .map(([header, rows, columns, codeInHeader]) => {
        const name = codeInHeader
          ? `${"x".repeat(header % 60)}\`code\``
          : "H".repeat(header);
        const cells = (cell: string) =>
          `|${cell}|`.concat(`${cell}|`.repeat(columns - 1));
        const markdown = `|a|${name}|${"b|".repeat(columns - 2)}\n${cells("-")}\n${`${cells("x")}\n`.repeat(rows)}`;
        return [markdown, markdown.length * 2 + (rows + 1) * columns * 40] as [
          string,
          number,
        ];
      });
    const spaces = " ".repeat(50_000);
    const times = (multiple: number, markdown: string): [string, number] => [
      markdown,
      markdown.length * multiple,
    ];
    const placeholder = new RegExp(
      `[${String.fromCharCode(0xe000)}-${String.fromCharCode(0xe003)}]`,
    );

    assertProperty(
      fc.property(fc.oneof(runs, table), ([markdown, limit]) => {
        const started = performance.now();
        const converted = markdownToSlackMrkdwn(markdown);
        expect(performance.now() - started).toBeLessThan(1_000);
        expect(converted.length).toBeLessThan(limit);
        expect(converted).not.toMatch(placeholder);
      }),
      {
        runs: 20,
        examples: [
          [
            times(
              25,
              [
                "**a ".repeat(25_000),
                "~~a ".repeat(25_000),
                `# a${spaces}x`,
                "| a |",
                `|-${spaces}x`,
                "a|b",
                `${spaces}|x`,
                "``x```".repeat(10_000),
                "~~~x\n".repeat(10_000),
                `${"~~~x\n".repeat(10_000)}\`\`\`\nx\n\`\`\`\n~~~`,
                Array.from(
                  { length: 250 },
                  (_, i) => `${"~".repeat(252 - i)}x`,
                ).join("\n"),
                "a\n".repeat(31_250),
                Array(16_000).fill("h").join("|"),
                Array(16_000).fill("-").join("|"),
                ...Array(16_000).fill("|"),
              ].join("\n"),
            ),
          ],
          [times(25, `\`${"https://a.test/".repeat(40_000)} \`이고`)],
          // Openers with no close below must not each search to the end.
          [times(25, "~~~x\n".repeat(30_000))],
          // Tables as they were bounded before they became a property.
          [
            times(
              2,
              `| h | b |\n|---|---|\n| ${"x".repeat(10_000)} | b |\n${"| a | b |\n".repeat(8_000)}`,
            ),
          ],
          [
            times(
              1,
              `|h|\n|-|\n${"|".repeat(1_000)}\n${"|x|\n".repeat(24_000)}`,
            ),
          ],
          [
            times(
              1,
              `|${"h|".repeat(2_000)}\n|${"-|".repeat(2_000)}\n${"|x|\n".repeat(2_000)}`,
            ),
          ],
          [
            [
              `|a|${"H".repeat(10_000)}|\n|-|-|\n${"|x|y|\n".repeat(1_000)}`,
              100_000,
            ],
          ],
          [
            [
              `|a|\`${"H".repeat(10_000)}\`|\n|-|-|\n${"|x|y|\n".repeat(100)}`,
              100_000,
            ],
          ],
        ],
      },
    );
  });
});
