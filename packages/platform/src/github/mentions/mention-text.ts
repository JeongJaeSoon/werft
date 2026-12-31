import type { UserLocale } from "@werft-ai/contracts";
import { isStopRequest } from "../../surface/index.ts";

// What a text on GitHub says to whoever reads it there. What GitHub does not
// show, a comment in the HTML or the name of a link's target, is dropped: an
// instruction nobody can see was not given by the person who seems to.

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
/** `[//]: # (words)`, which GitHub shows nothing of. */
const LINK_DEFINITION = /^ {0,3}\[[^\]\n]+\]:[^\n]*$/gm;
const HIDDEN_ATTRIBUTE =
  /<([a-z][a-z0-9]*)\b[^>]*\bhidden\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
/** What an image or a link says only on a mouse, or to a machine. */
const IMAGE = /!\[[^\]\n]*\]\([^)\n]*\)|<img\b[^>]*>/gi;
const LINK_TITLE = /(\]\([^\s)]+)\s+(?:"[^"\n]*"|'[^'\n]*')\)/g;
// Zero-width, bidirectional and tag characters, which read as nothing.
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

/** The text as GitHub shows it, near enough: nothing unseen is in it. */
export const visibleText = (markdown: string): string =>
  markdown
    .replace(HTML_COMMENT, "")
    .replace(HIDDEN_ATTRIBUTE, "")
    .replace(LINK_DEFINITION, "")
    .replace(IMAGE, "[image]")
    .replace(LINK_TITLE, "$1)")
    .replace(INVISIBLE, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    // Not the first line's indent, which may make it code.
    .replace(/^\n+|\s+$/g, "");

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
  return kept
    .join("\n")
    .replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, " ")
    .replace(/<(blockquote|pre|code)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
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
  for (const call of calls) {
    const after = own.slice(call.index + call[0].length);
    const slash = /^[ \t]*\/(?=\S)/.exec(after);
    if (slash === null) continue;
    const said = after.slice(slash[0].length);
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
