import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { unescapeSlackText } from "./slack-entities.ts";
import { escapeSlackControls } from "./slack-presentation.ts";
import { withoutBotMention } from "./slack-session-handler.ts";

// What Slack does to the text it delivers: these three characters, and no
// others, become entities, inside code too.
const slackEscape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const text = fc
  .array(
    fc.oneof(
      fc.constantFrom(
        "&",
        "<",
        ">",
        "&amp;",
        "&lt;",
        "&gt;",
        "&amp;amp;",
        "&quot;",
        "&#39;",
        "&nbsp;",
        "&amp",
        "`",
        "```\n",
        "\n",
        " ",
        "if a && b {}",
        "x <T> y",
      ),
      fc.string({ maxLength: 4 }),
    ),
    { maxLength: 8 },
  )
  .map((pieces) => pieces.join(""));

// Slack writes its own notation raw and escapes the text inside it.
const notation = fc.oneof(
  fc.constantFrom("#C1", "@U1", "!here"),
  text.map((label) => `https://x.dev/a?b=1&c=2|${label}`),
);

const message = fc.array(
  fc.oneof(
    text.map((value) => ({ text: value })),
    notation.map((value) => ({ notation: value })),
  ),
  { maxLength: 6 },
);

describe("unescapeSlackText", () => {
  test("reads back, once, the text Slack escaped, and no other entity", () => {
    assertProperty(
      fc.property(message, (parts) => {
        const delivered = parts
          .map((part) =>
            "text" in part
              ? slackEscape(part.text)
              : `<${slackEscape(part.notation)}>`,
          )
          .join("");
        const meant = parts
          .map((part) => ("text" in part ? part.text : `<${part.notation}>`))
          .join("");
        expect(unescapeSlackText(delivered)).toBe(meant);
      }),
    );
    assertProperty(
      fc.property(
        text.filter((value) => !/&(?:amp|lt|gt);/.test(value)),
        (value) => {
          expect(unescapeSlackText(value)).toBe(value);
        },
      ),
    );
  });

  test("what the bot writes is escaped as before", () => {
    expect(escapeSlackControls("A && B <x> `c`", undefined)).toBe(
      "A &amp;&amp; B &lt;x&gt; `c`",
    );
  });

  test("the bot's text keeps an entity already written and escapes every other ampersand, in code too", () => {
    const ENTITIES = ["&amp;", "&lt;", "&gt;"];
    const pieces = fc.array(
      fc.constantFrom(
        "a",
        " ",
        "`",
        "&",
        ...ENTITIES,
        "&quot;",
        "&copy;",
        "&amp",
        "&gt",
      ),
      { maxLength: 12 },
    );
    assertProperty(
      fc.property(pieces, (parts) => {
        expect(escapeSlackControls(parts.join(""))).toBe(
          parts
            .map((part) =>
              ENTITIES.includes(part) ? part : part.replaceAll("&", "&amp;"),
            )
            .join(""),
        );
      }),
      { examples: [[["&gt;", " ", "`", "&gt;", "&lt;", "&amp;", "`"]]] },
    );
  });

  test("an escaped mention is not the bot's mention", () => {
    const raw = "&lt;@UBOT&gt; deploy &amp;&amp; test";
    expect(withoutBotMention(raw, "UBOT")).toBe(raw);
    expect(unescapeSlackText(withoutBotMention(raw, "UBOT"))).toBe(
      "<@UBOT> deploy && test",
    );
  });

  test("the real mention is cut before the entities are read", () => {
    expect(
      unescapeSlackText(withoutBotMention("<@UBOT> a &amp;&amp; b", "UBOT")),
    ).toBe("a && b");
  });
});
