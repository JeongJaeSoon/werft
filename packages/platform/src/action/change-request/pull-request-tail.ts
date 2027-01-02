import { coAuthorOf, coAuthorOfLink } from "../../sessions/index.ts";
import type { SessionAttributionRecord } from "../ports/session-attribution.ts";
import { type MarkdownLine, markdownLines } from "./markdown-lines.ts";

export type TailRequester =
  | { kind: "none" }
  | {
      kind: "person";
      github: { id: string; login: string } | null;
      surface: "Slack" | "web console" | "API key" | "platform";
    }
  // Who called on GitHub; named as the co-author too once `linked`.
  | { kind: "caller"; id: string; login: string; linked: boolean };

export function surfaceOfChannel(
  channel: "web" | "slack" | "api" | null,
): "Slack" | "web console" | "API key" | "platform" {
  return channel === "slack"
    ? "Slack"
    : channel === "web"
      ? "web console"
      : channel === "api"
        ? "API key"
        : "platform";
}

// No `@` before the login: GitHub would notify the person.
function requestedByValue(requester: TailRequester): string {
  if (requester.kind === "none") return "none (App only)";
  if (requester.kind === "caller") {
    return `${coAuthorOfLink(requester)?.name ?? "a person"} (GitHub)`;
  }
  const who =
    coAuthorOfLink(requester.github)?.name ??
    "a person without a linked GitHub account";
  return `${who} (${requester.surface})`;
}

/** Where the platform's part of a pull request body starts and ends. */
export const PULL_REQUEST_TAIL_MARKER = "<!-- werft:pr-tail -->";
export const PULL_REQUEST_TAIL_END_MARKER = "<!-- /werft:pr-tail -->";

/**
 * The pull request body's tail: how to find the session again. The body is
 * anyone's to edit, so this is a pointer, never evidence.
 */
export function pullRequestTail(input: {
  sessionId: string;
  sessionUrl: string | null;
  commit: string;
  record: SessionAttributionRecord | null;
  /**
   * Who asked for the turn that pushed the commit: the tail's co-author.
   * Without it (that turn is not on record) the starter is, and no
   * `Requested by` line is written.
   */
  requester?: TailRequester | null;
  /** The name the App is called by, where calls on GitHub are read. */
  calledAs?: string | null;
}): string {
  const { record } = input;
  const requester = input.requester ?? null;
  const starterCoAuthor = coAuthorOf(record);
  const coAuthor =
    requester === null
      ? starterCoAuthor
      : requester.kind === "person"
        ? coAuthorOfLink(requester.github)
        : requester.kind === "caller" && requester.linked
          ? coAuthorOfLink(requester)
          : null;
  // No `@` before the login: the tail must not notify the person.
  const starter =
    record === null
      ? "unknown"
      : starterCoAuthor !== null
        ? `GitHub account linked (${starterCoAuthor.name})`
        : record.starter === null
          ? "none (App only)"
          : "GitHub account not linked (App only)";
  const link =
    input.sessionUrl === null ? "" : ` · [session](<${input.sessionUrl}>)`;
  const lines = [
    "---",
    PULL_REQUEST_TAIL_MARKER,
    `Opened in a Werft session${link} · commit \`${input.commit.slice(0, 7)}\``,
    ...(input.calledAs == null
      ? []
      : [
          `To ask for a change or an answer here, call \`@${input.calledAs}\` in a comment.`,
        ]),
    "",
    "<details><summary>Details</summary>",
    "",
    `- Session: \`${input.sessionId}\``,
    `- Agent: ${record?.agentId ? `\`${record.agentId}\`` : "none"}, release ${record?.agentReleaseId ? `\`${record.agentReleaseId}\`` : "none"}`,
    `- Trigger: ${record?.trigger ?? "unknown"}`,
    `- Started by: ${starter}`,
    ...(requester === null
      ? []
      : [`- Requested by: ${requestedByValue(requester)}`]),
    "</details>",
    // Kept in the body: a squash merge's default message is the body, and
    // this line is what names the co-author there.
    ...(coAuthor === null
      ? []
      : ["", `Co-authored-by: ${coAuthor.name} <${coAuthor.email}>`]),
    PULL_REQUEST_TAIL_END_MARKER,
  ];
  return lines.join("\n");
}

type TailShape = {
  lines: readonly { line: RegExp; optional?: true }[];
  /** The `Started by` line that names a linked login, captured. */
  linked: RegExp;
  requested?: RegExp;
};

// What pullRequestTail writes between the markers, in order, now and before
// the folded tail; `optional` lines may be missing. Anything else there (a
// line a person added) is theirs.
const TAIL_SHAPES: readonly TailShape[] = [
  {
    lines: [
      // This and `Push request` below: tails written while a pull request
      // came from a push request.
      {
        line: /^<!-- agent-platform:push-request [A-Za-z0-9_-]{1,64} -->$/,
        optional: true,
      },
      {
        line: /^Opened in a Werft session(?: · \[session\]\(<\S+>\))? · commit `[0-9a-f]{7}`$/,
      },
      {
        line: /^To ask for a change or an answer here, call `@[A-Za-z0-9-]+` in a comment\.$/,
        optional: true,
      },
      { line: /^$/ },
      { line: /^<details><summary>Details<\/summary>$/ },
      { line: /^$/ },
      { line: /^- Session: `[^`]+`$/ },
      { line: /^- Agent: (`[^`]+`|none), release (`[^`]+`|none)$/ },
      { line: /^- Push request: `[^`]+`$/, optional: true },
      { line: /^- Trigger: [a-z_]+$/ },
      {
        line: /^- Started by: (unknown|none \(App only\)|GitHub account not linked \(App only\)|GitHub account linked \([A-Za-z0-9-]+\))$/,
      },
      // Reserved for the turn's requester, in the values the action
      // broker's caller mapping names; anything else there is a person's.
      {
        line: /^- Requested by: (?:[A-Za-z0-9-]+|a person without a linked GitHub account) \((?:Slack|web console|API key|platform)\)$|^- Requested by: (?:[A-Za-z0-9-]+|a person) \(GitHub\)$|^- Requested by: none \(App only\)$/,
        optional: true,
      },
      { line: /^<\/details>$/ },
    ],
    linked: /^- Started by: GitHub account linked \(([A-Za-z0-9-]+)\)$/,
    requested:
      /^- Requested by: ([A-Za-z0-9-]+) \((?:Slack|web console|API key|platform|GitHub)\)$/,
  },
  {
    lines: [
      // Pull requests opened before the rename still carry the old name.
      {
        line: /^Opened by (?:Werft|agent-platform) from session `[^`]+`, commit `[^`]+`\.$/,
      },
      { line: /^$/ },
      { line: /^- Session: \S+$/, optional: true },
      { line: /^- Agent: (`[^`]+`|none), release (`[^`]+`|none)$/ },
      { line: /^- Push request: `[^`]+`$/ },
      { line: /^- Trigger: [a-z_]+$/ },
      {
        line: /^- Started by: (unknown|none \(App only\)|GitHub account not linked \(App only\)|GitHub account linked \(@[A-Za-z0-9-]+\))$/,
      },
    ],
    linked: /^- Started by: GitHub account linked \(@([A-Za-z0-9-]+)\)$/,
  },
];
const TAIL_CO_AUTHOR =
  /^Co-authored-by: ([A-Za-z0-9-]+) <[1-9][0-9]*\+([A-Za-z0-9-]+)@users\.noreply\.github\.com>$/;

const QUOTING_ELEMENT =
  /<(\/?)(details|pre|div|table|blockquote|section|textarea|script|style)\b[^>]*>/gi;

/** Whether the lines between two markers are exactly a tail the platform wrote. */
function isTailContent(content: readonly string[]): boolean {
  const lines = content.map((line) => line.trimEnd());
  return TAIL_SHAPES.some((shape) => fitsShape(lines, shape));
}

function fitsShape(lines: readonly string[], shape: TailShape): boolean {
  let at = 0;
  let login: string | undefined;
  let requestedLogin: string | undefined;
  let requestedLine = false;
  let calledOnGitHub = false;
  for (const { line, optional } of shape.lines) {
    const next = lines[at];
    if (next !== undefined && line.test(next)) {
      login ??= shape.linked.exec(next)?.[1];
      if (next.startsWith("- Requested by: ")) {
        requestedLine = true;
        calledOnGitHub = next.endsWith(" (GitHub)");
        requestedLogin = shape.requested?.exec(next)?.[1];
      }
      at += 1;
    } else if (!optional) return false;
  }
  // The platform writes Co-authored-by exactly when the person it names is
  // linked, for that login; any other one is a person's. A tail with a
  // `Requested by` line names the requester; an older one, the starter. A
  // caller on GitHub is named without being linked too.
  if (requestedLine) login = requestedLogin;
  if (login === undefined || (calledOnGitHub && at === lines.length)) {
    return at === lines.length;
  }
  const coAuthor = TAIL_CO_AUTHOR.exec(lines[at + 1] ?? "");
  return (
    at + 2 === lines.length &&
    lines[at] === "" &&
    coAuthor?.[1] === login &&
    coAuthor[2] === login
  );
}

/**
 * One line read left to right: whether it ends inside an HTML comment, given
 * whether it starts in one, and its text outside comments and code spans,
 * where elements still count. Inside a comment a backtick is text; a code
 * span closes only on a backtick run of its own length (CommonMark). Each cut
 * leaves a space, so pieces either side never join into a tag.
 */
function scanLine(
  line: string,
  inComment: boolean,
): { inComment: boolean; outside: string } {
  let outside = "";
  let at = 0;
  let inside = inComment;
  while (at < line.length) {
    if (inside) {
      const close = line.indexOf("-->", at);
      if (close === -1) return { inComment: true, outside };
      at = close + 3;
      inside = false;
      outside += " ";
      continue;
    }
    const next = /<!--|`+/g;
    next.lastIndex = at;
    const found = next.exec(line);
    if (found === null) break;
    outside += line.slice(at, found.index);
    at = found.index + found[0].length;
    if (found[0] === "<!--") {
      inside = true;
      continue;
    }
    const run = found[0];
    const closing = new RegExp(`(?<!\`)${run}(?!\`)`, "g");
    closing.lastIndex = at;
    const end = closing.exec(line);
    // An unmatched run is literal backticks.
    if (end !== null) at = end.index + run.length;
    outside += " ";
  }
  return { inComment: inside, outside: outside + line.slice(at) };
}

/**
 * `body` with its tail replaced by `tail`. The tail is a start marker line
 * and the next end marker line, each alone and unindented on its line,
 * outside a fenced code block, an HTML comment and an HTML element such as
 * `<details>` (the tail's own `<details>` aside), with
 * only the platform's own lines between them; the last such pair is the one
 * replaced. Markers a person quotes are text. A body without such a pair
 * (from before the end marker, or one a person cut or edited) keeps all it
 * has and gets the tail added, after closing any block it leaves open. Text
 * around the tail is kept as written, but for what `change` makes of the text
 * above it.
 */
export function withPullRequestTail(
  body: string,
  tail: string,
  change: (above: string) => string = (above) => above,
): string {
  const split = splitTail(body);
  return [change(split.head), tail, split.found ? split.rest : ""]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** What `withPullRequestTail` gives `change`, before it closes anything. */
export function textAboveTail(body: string): string {
  const split = splitTail(body);
  return split.found ? split.head : body;
}

/**
 * `body` without the tail `withPullRequestTail` would replace; a body that
 * has none is answered as it is, nothing closed or added.
 */
export function withoutPullRequestTail(body: string): string {
  const split = splitTail(body);
  if (!split.found) return body;
  return [split.head, split.rest].filter((part) => part !== "").join("\n\n");
}

/**
 * Whether the lines hold both ends of every comment and quoting element in
 * them: taking such lines out leaves what is around them as it was.
 */
export function holdsWholeElements(lines: readonly MarkdownLine[]): boolean {
  const open: string[] = [];
  let inComment = false;
  for (const { text, code } of lines) {
    if (code && !inComment) continue;
    const scanned = scanLine(text, inComment);
    inComment = scanned.inComment;
    for (const [, close, name] of scanned.outside.matchAll(QUOTING_ELEMENT)) {
      const tag = (name ?? "").toLowerCase();
      if (close === "") open.push(tag);
      else if (open.pop() !== tag) return false;
    }
  }
  return !inComment && open.length === 0;
}

/**
 * The text before and after the tail. Without one, `head` is the body with
 * trailing blank lines dropped and every block it leaves open closed.
 */
function splitTail(
  body: string,
):
  | { found: false; head: string }
  | { found: true; head: string; rest: string } {
  // GitHub's editor saves CRLF. The result is cut from `body` at these
  // offsets, so the person's text keeps its own line endings.
  const { lines: read, unclosed } = markdownLines(body);
  const lines = read.map(({ text }) => text);
  const endOf = (at: number) =>
    (read[at]?.from ?? 0) + (lines[at]?.length ?? 0);
  const blank = (at: number) => lines[at]?.trim() === "";
  // `body` up to the end of the last line before `at` that has text.
  const headBefore = (at: number) => {
    let last = at - 1;
    while (last >= 0 && blank(last)) last -= 1;
    return last < 0 ? "" : body.slice(0, endOf(last));
  };
  const fence = unclosed?.fence ?? null;
  // HTML elements a person opened around Markdown (`<details>` around a
  // pasted example): markers inside them are quoted.
  const open: string[] = [];
  // An HTML comment a person left open (`<!-- draft` with no end) hides
  // everything after it, a tail included.
  let inComment = false;
  let pair: [number, number] | null = null;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    // A line that starts in a comment opens no fence.
    if (!inComment && read[at]?.code) continue;
    if (
      !inComment &&
      open.length === 0 &&
      line.trimEnd() === PULL_REQUEST_TAIL_MARKER
    ) {
      // The tail holds its own `<details>`, so its lines are matched as a
      // whole before the element scan below can count them as quoted.
      // The platform writes its markers flush left; an indented one is
      // quoted (an indented code block, a list item).
      let end = at + 1;
      while (
        end < lines.length &&
        lines[end]?.trimEnd() !== PULL_REQUEST_TAIL_END_MARKER
      ) {
        end += 1;
      }
      if (end < lines.length && isTailContent(lines.slice(at + 1, end))) {
        pair = [at, end];
        at = end;
        continue;
      }
    }
    const scanned = scanLine(line, inComment);
    inComment = scanned.inComment;
    for (const [, close, name] of scanned.outside.matchAll(QUOTING_ELEMENT)) {
      const tag = (name ?? "").toLowerCase();
      if (close === "") open.push(tag);
      else if (open.lastIndexOf(tag) !== -1) {
        open.splice(open.lastIndexOf(tag), 1);
      }
    }
  }
  if (pair === null) {
    // Closed first, or the tail lands inside the person's unclosed block and
    // is never found again: each refresh would add one more.
    const closing = [
      ...(inComment ? ["-->"] : []),
      ...(fence === null ? [] : [fence]),
      ...open.reverse().map((tag) => `</${tag}>`),
    ];
    const head = [headBefore(lines.length), ...closing]
      .filter((part) => part !== "")
      .join("\n");
    return { found: false, head };
  }
  const [from, to] = pair;
  // The marker follows the tail's own `---` line; keep the text above it.
  let top = from;
  while (top > 0 && blank(top - 1)) top -= 1;
  if (top > 0 && lines[top - 1]?.trim() === "---") top -= 1;
  const head = headBefore(top);
  let next = to + 1;
  while (next < lines.length && blank(next)) next += 1;
  const rest = next < lines.length ? body.slice(read[next]?.from) : "";
  return { found: true, head, rest };
}

const NO_TAIL = "\u0000";

/**
 * `text` with any code fence or HTML element it leaves open closed, so text
 * placed after it is not swallowed. Uses the scan `withPullRequestTail` runs
 * on a body that has no tail, with a placeholder in the tail's place.
 */
export function closeOpenBlocks(text: string): string {
  const closed = withPullRequestTail(text, NO_TAIL);
  return closed === NO_TAIL ? "" : closed.slice(0, -(NO_TAIL.length + 2));
}
