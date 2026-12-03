import { describe, expect, test } from "bun:test";
import type { SurfaceOutboxClaim } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  replaceSlackReferences,
  slackOutboxGuard,
  stripSlackGroupMentions,
} from "./slack-outbox-render.ts";
import { mapCodeAndText } from "./slack-presentation.ts";

// The patterns the guard ran before it read references in linear time. What
// it finds, and so what it keeps and drops, must not change.
const OLD_REFERENCE =
  /\[([^\]\n]*)\]\(\s*<?([^()\s<>]+)>?\s*\)|<([^<>\n]+)>|((?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|\b(?:[A-Za-z0-9-]+\.)*slack\.com\/)[^\s<>()[\]|"'`]*)|(?<![A-Za-z0-9])([CGD](?=[A-Z0-9]*\d)[A-Z0-9]{8,11})(?![A-Za-z0-9])/gi;
const OLD_GROUP_CONTROL =
  /(^|[ \t]+)?(?:<!(?:here|channel|everyone)(?:\|[^<>\n]*)?>|<!subteam\^[^<>\n]*>)([ \t]+)?/gim;
const OLD_GROUP_WORD =
  /(^|[ \t]+)?(?<![A-Za-z0-9@.])@(?:here|channel|everyone)(?![A-Za-z0-9])([ \t]+)?/gim;

const dropSpaced = (_: string, before?: string, after?: string) =>
  before && after ? " " : "";

// Each match as it was found, with every group, in the text around it.
const shown = (whole: string, ...groups: (string | undefined)[]) =>
  "⟦" +
  JSON.stringify([whole, ...Array.from({ length: 5 }, (_, i) => groups[i])]) +
  "⟧";

// Pieces of links, controls, URLs, Slack hosts and channel ids, and the
// characters around them that decide where one starts or ends.
const referencePiece = fc.constantFrom(
  "[",
  "]",
  "(",
  ")",
  "](",
  "<",
  ">",
  "|",
  "!",
  "#",
  " ",
  "\n",
  "\t",
  ".",
  "..",
  "-",
  "_",
  "+",
  ":",
  "/",
  "://",
  "%43",
  "?team=",
  "&id=",
  "a",
  "x",
  "Z",
  "1",
  "C",
  "g",
  "d",
  "https",
  "Http",
  "web+x",
  "slack.com/",
  "SLACK.com/",
  ".slack.com/",
  "app.",
  "acme-1.",
  "-x.",
  "archives/",
  "client/",
  "C08AWAY222",
  "c08away222",
  "T08TEAM111",
  "C1234567",
  "G08PRIV333X",
  "D08DIRECT4",
  "<@U0ADA>",
  "<#C08AWAY222|x>",
  '"',
  "'",
  "`",
  "é",
);
const referenceText = fc
  .array(referencePiece, { maxLength: 30 })
  .map((pieces) => pieces.join(""));

const groupPiece = fc.constantFrom(
  " ",
  "  ",
  "\t",
  "\n",
  "a",
  ".",
  "@",
  "`",
  "```",
  "<!here>",
  "<!channel|all>",
  "<!everyone>",
  "<!subteam^S0|team>",
  "@here",
  "@channel",
  "@everyone",
  "x@here",
  "<",
  ">",
  "!",
  "|",
);
const groupText = fc
  .array(groupPiece, { maxLength: 30 })
  .map((pieces) => pieces.join(""));

const SCOPE = { teamId: "T08TEAM111", channelId: "C08HERE111" };
const claim: Pick<
  SurfaceOutboxClaim,
  "kind" | "channelId" | "conversationScope"
> = {
  kind: "reply",
  channelId: SCOPE.channelId,
  conversationScope: { kind: "channel", ...SCOPE },
} as Pick<SurfaceOutboxClaim, "kind" | "channelId" | "conversationScope">;

describe("reading Slack references in linear time", () => {
  test("finds what the old pattern found, where it found it, with the same groups", () => {
    assertProperty(
      fc.property(referenceText, (text) => {
        expect(replaceSlackReferences(text, shown)).toBe(
          text.replace(OLD_REFERENCE, shown),
        );
      }),
      { runs: 3000 },
    );
  });

  test("drops the same group mentions as the old patterns", () => {
    assertProperty(
      fc.property(groupText, (text) => {
        expect(stripSlackGroupMentions(text)).toBe(
          mapCodeAndText(
            text,
            (part) =>
              part
                .replace(OLD_GROUP_CONTROL, dropSpaced)
                .replace(OLD_GROUP_WORD, dropSpaced),
            (code) => code,
          ),
        );
      }),
      { runs: 2000 },
    );
  });

  test("a guard asked again for a text answers as a fresh one does, and drops the same ids", () => {
    assertProperty(
      fc.property(
        fc.array(referenceText, { minLength: 1, maxLength: 4 }),
        fc.array(fc.nat(), { minLength: 1, maxLength: 12 }),
        (texts, picks) => {
          const once = slackOutboxGuard(claim);
          const fresh = new Set<string>();
          for (const pick of picks) {
            const text = texts[pick % texts.length] as string;
            const alone = slackOutboxGuard(claim);
            expect(once.guard(text)).toBe(alone.guard(text));
            for (const id of alone.dropped) fresh.add(id);
          }
          expect([...once.dropped].sort()).toEqual([...fresh].sort());
        },
      ),
      { runs: 300 },
    );
  });

  test("a guard works out a text it was given before only once", () => {
    const { guard, dropped } = slackOutboxGuard(claim);
    const text = "see https://acme.slack.com/archives/C08AWAY222";
    const first = guard(text);
    expect([...dropped]).toEqual(["C08AWAY222"]);
    dropped.clear();
    expect(guard(text)).toBe(first);
    expect([...dropped]).toEqual([]);
  });
});

// A model's answer can hold one long word: a URL, base64, a log line. The
// slack role's one event loop sends every row, so a guard that took seconds
// on it held back every Slack post meanwhile.
describe("a long word is guarded in time linear in its length", () => {
  const LIMIT_MS = 500;
  const words: [string, string][] = [
    ["letters, 40k", "x".repeat(40_000)],
    ["letters, 100k", "x".repeat(100_000)],
    ["dotted labels, 40k", "a.".repeat(20_000)],
    ["dashed labels, 40k", "a-".repeat(20_000)],
    ["open brackets, 40k", "[".repeat(40_000)],
    ["a run of spaces, 40k", `a${" ".repeat(40_000)}b`],
  ];
  for (const [name, word] of words) {
    test(name, () => {
      const { guard } = slackOutboxGuard(claim);
      const started = performance.now();
      expect(guard(word)).toBe(word);
      expect(performance.now() - started).toBeLessThan(LIMIT_MS);
    }, 120_000);
  }
});
