import type { UserLocale } from "@werft-ai/contracts";
import { isStopRequest } from "../../surface/index.ts";

// What a text on GitHub says to whoever reads it there. What GitHub does not
// show, a comment in the HTML or the name of a link's target, is dropped: an
// instruction nobody can see was not given by the person who seems to.

//
// Anyone may write 65,536 characters here, so each step reads the text a set
// number of times whatever it says. A pattern that opens in many places and
// looks for its end from each would not: `nextOf` finds the ends of those.

/**
 * The first match at or after a place, for places that only go up: what was
 * found is kept until a place is past it.
 */
function nextOf(
  text: string,
  pattern: RegExp,
): (from: number) => number | null {
  let at: number | null = -1;
  return (from) => {
    if (at !== null && at < from) {
      pattern.lastIndex = from;
      at = pattern.exec(text)?.index ?? null;
    }
    return at;
  };
}

type Span = { from: number; to: number };

/** The text with `instead` for each span that opens after the one before. */
function without(
  text: string,
  opens: RegExp,
  spanOf: (open: RegExpExecArray) => Span | null,
  instead: string,
): string {
  let kept = "";
  let read = 0;
  for (const open of text.matchAll(opens)) {
    if (open.index < read) continue;
    const span = spanOf(open);
    if (span === null) continue;
    kept += text.slice(read, span.from) + instead;
    read = span.to;
  }
  return kept + text.slice(read);
}

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** `[//]: # (words)`, which GitHub shows nothing of. */
const LINK_DEFINITION = /^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm;
// Zero-width, bidirectional and tag characters, which read as nothing.
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

/** `<p hidden>words</p>`. */
function withoutHidden(text: string): string {
  const closings = new Map<string, { spans: Span[]; next: number }>();
  for (const closing of text.matchAll(/<\/([a-z][a-z0-9]*)\s*>/gi)) {
    const name = (closing[1] ?? "").toLowerCase();
    const of = closings.get(name) ?? { spans: [], next: 0 };
    of.spans.push({
      from: closing.index,
      to: closing.index + closing[0].length,
    });
    closings.set(name, of);
  }
  const nextEnd = nextOf(text, />/g);
  const nextHidden = nextOf(text, /\bhidden\b/gi);
  return without(
    text,
    /<([a-z][a-z0-9]*)\b/gi,
    (open) => {
      const named = open.index + open[0].length;
      const end = nextEnd(named);
      const hidden = nextHidden(named);
      if (end === null || hidden === null || hidden > end) return null;
      const of = closings.get((open[1] ?? "").toLowerCase());
      if (of === undefined) return null;
      while ((of.spans[of.next]?.from ?? end) < end) of.next += 1;
      const closing = of.spans[of.next];
      return closing === undefined
        ? null
        : { from: open.index, to: closing.to };
    },
    "",
  );
}

/** What an image says only to a machine: `![words](url)` and `<img …>`. */
function withoutImages(text: string): string {
  const nextTagEnd = nextOf(text, />/g);
  const nextWordsEnd = nextOf(text, /[\]\n]/g);
  const nextTargetEnd = nextOf(text, /[)\n]/g);
  return without(
    text,
    /!\[|<img\b/gi,
    (open) => {
      const from = open.index;
      const inside = from + open[0].length;
      if (open[0] !== "![") {
        const end = nextTagEnd(inside);
        return end === null ? null : { from, to: end + 1 };
      }
      const words = nextWordsEnd(inside);
      if (words === null || !text.startsWith("](", words)) return null;
      const target = nextTargetEnd(words + 2);
      return target === null || text[target] !== ")"
        ? null
        : { from, to: target + 1 };
    },
    "[image]",
  );
}

/** What a link says only on a mouse: `[words](url "title")`. */
function withoutLinkTitles(text: string): string {
  const nextUrlEnd = nextOf(text, /[\s)]/g);
  const nextWord = nextOf(text, /\S/g);
  const nextQuoteEnd = {
    '"': nextOf(text, /["\n]/g),
    "'": nextOf(text, /['\n]/g),
  };
  return without(
    text,
    /\]\(/g,
    (open) => {
      const url = open.index + open[0].length;
      const from = nextUrlEnd(url);
      if (from === null || from === url || text[from] === ")") return null;
      const title = nextWord(from);
      const quote = title === null ? undefined : text[title];
      if (title === null || (quote !== '"' && quote !== "'")) return null;
      const end = nextQuoteEnd[quote](title + 1);
      return end === null || !text.startsWith(`${quote})`, end)
        ? null
        : { from, to: end + 1 };
    },
    "",
  );
}

/** `` `code` ``, which ends at the next run of as many backticks. */
function withoutCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)];
  const endOf = new Map<number, number>();
  const next = new Map<number, number>();
  for (const run of runs.reverse()) {
    const { length } = run[0];
    const closing = next.get(length);
    if (closing !== undefined) endOf.set(run.index, closing + length);
    next.set(length, run.index);
  }
  return without(
    text,
    /`+/g,
    ({ index: from }) => {
      const to = endOf.get(from);
      return to === undefined ? null : { from, to };
    },
    " ",
  );
}

/**
 * Lines end in LF alone, as every pattern here reads them. Markdown ends a
 * line at a CR too; the other two end one only in a pattern's `^` and `$`.
 */
const oneLineEnd = (text: string) =>
  text.replace(/\r\n?/g, "\n").replace(/[\u2028\u2029]/g, " ");

/** The text as GitHub shows it, near enough: nothing unseen is in it. */
export function visibleText(markdown: string): string {
  const shown = withoutHidden(
    oneLineEnd(markdown).replace(HTML_COMMENT, ""),
  ).replace(LINK_DEFINITION, "");
  return (
    withoutLinkTitles(withoutImages(shown))
      .replace(INVISIBLE, "")
      .replace(/(?<![ \t])[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      // Not the first line's indent, which may make it code.
      .replace(/^\n+/, "")
      .trimEnd()
  );
}

/**
 * The visible text without what is not its writer speaking: quotes, a line
 * that goes on with one, and code.
 */
export function ownWords(visible: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  let quoted = false;
  for (const line of visible.split(/\r?\n/)) {
    const marks = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) {
      if (marks?.startsWith(fence)) fence = null;
      continue;
    }
    if (marks !== undefined) {
      fence = marks;
      quoted = false;
      continue;
    }
    if (/^ {0,3}(?:(?:[-*+]|\d+[.)])\s+)*>/.test(line)) {
      quoted = true;
      continue;
    }
    // CommonMark's lazy continuation: shown inside the quote before it.
    quoted &&= line.trim() !== "";
    if (!quoted && !/^(?: {4}|\t)/.test(line)) kept.push(line);
  }
  return withoutCodeSpans(kept.join("\n")).replace(
    /<(blockquote|pre|code)\b[\s\S]*?(?:<\/\1\s*>|$)/gi,
    " ",
  );
}

/** Where the App is called: its login is `<slug>[bot]`. */
const callsOf = (slug: string) =>
  new RegExp(
    `(?<![\\w@/.-])@${slug.replace(/[^\w-]/g, "\\$&")}(?:\\[bot\\])?(?![\\w-]|\\.\\w|/\\w[\\w-]*/)`,
    "gi",
  );

/** Whether the writer calls the App in their own words. */
export const callsApp = (markdown: string, slug: string): boolean =>
  callsOf(slug).test(ownWords(visibleText(markdown)));

/**
 * The agent the writer names right after the App (`@app /name …`), by the
 * agents' own names, read from the front: a name may have spaces in it, and
 * of two that fit the longer is meant. `unknown`: a name, and no agent's.
 */
export function namedAgent<Agent extends { name: string }>(
  markdown: string,
  slug: string,
  agents: readonly Agent[],
):
  | { is: "agent"; agent: Agent; rest: string }
  | { is: "several"; agents: Agent[] }
  | { is: "unknown" }
  | { is: "none"; rest: string } {
  const own = ownWords(visibleText(markdown));
  const calls = [...own.matchAll(callsOf(slug))];
  const plain = own.replace(callsOf(slug), " ").trim();
  const slashed = /[ \t]*\/(?=\S)/y;
  for (const call of calls) {
    slashed.lastIndex = call.index + call[0].length;
    if (!slashed.test(own)) continue;
    const said = own.slice(slashed.lastIndex);
    const fits = (name: string) => {
      const folded = said.slice(0, name.length);
      return (
        folded.localeCompare(name, undefined, { sensitivity: "accent" }) ===
          0 &&
        // Korean and Japanese write what follows a name without a space.
        !/^[\p{Script=Latin}\p{N}_-]/u.test(said.slice(name.length))
      );
    };
    const named = agents
      .filter(({ name }) => name !== "" && fits(name))
      .sort((one, other) => other.name.length - one.name.length);
    const [agent] = named;
    if (agent === undefined) return { is: "unknown" };
    const alike = named.filter(({ name }) => name.length === agent.name.length);
    if (alike.length > 1) return { is: "several", agents: alike };
    const before = own.slice(0, call.index);
    return {
      is: "agent",
      agent,
      rest: `${before} ${said.slice(agent.name.length)}`.trim(),
    };
  }
  return { is: "none", rest: plain };
}

/** Whether all the writer says is to stop. */
export const asksToStop = (rest: string): boolean => isStopRequest(rest);

/** What a sentence of the platform's own is answered in: the writer's words. */
export function localeOf(markdown: string): UserLocale {
  const own = ownWords(visibleText(markdown));
  if (/[\p{Script=Hangul}]/u.test(own)) return "ko";
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(own)) return "ja";
  return "en";
}
