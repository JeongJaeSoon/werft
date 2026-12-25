import { urlEnd } from "./slack-mrkdwn.ts";
import { isSafeLink, mapCodeAndText } from "./slack-presentation.ts";

// A section's text may not pass 3000 characters.
const SECTION_TEXT_MAX = 3_000;
const FENCE = "```";

// A control, or a bare URL up to what cannot be part of one: a space, a
// bracket (escaped or not), a pipe or a backtick.
const CONTROL_OR_URL = /<[^<>\n]*>|https?:\/\/(?:(?!&lt;|&gt;)[^\s<>|`])+/g;

// A section reads `#channel` and `@name` as links unless verbatim, which also
// leaves a bare URL as text: each goes in brackets, as a post's text links it.
const linkBareUrls = (text: string) =>
  mapCodeAndText(
    text,
    (part) =>
      part.replace(CONTROL_OR_URL, (found) => {
        if (found.startsWith("<")) return found;
        let end = urlEnd(found);
        // The `;` that ends an escape such as `&amp;` is no punctuation.
        if (found[end] === ";" && /&[a-z]+$/.test(found.slice(0, end)))
          end += 1;
        const url = found.slice(0, end);
        return isSafeLink(url) ? `<${url}>${found.slice(end)}` : found;
      }),
    (code) => code,
  );

/** A context element holds at most this many characters. */
const CONTEXT_TEXT_MAX = 3_000;

/**
 * Escaped mrkdwn as Werft's one grey context line, read as a section reads
 * it; null when the line is longer than the element holds.
 */
export function slackContextLine(text: string): unknown | null {
  const linked = linkBareUrls(text);
  return linked.length > CONTEXT_TEXT_MAX
    ? null
    : {
        type: "context",
        elements: [{ type: "mrkdwn", text: linked, verbatim: true }],
      };
}

type Span = { start: number; end: number; mark: string };

/** Where the text's code is, as the escaping reads it. */
function codeSpans(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  mapCodeAndText(
    text,
    (part) => {
      at += part.length;
      return part;
    },
    (code) => {
      const mark = code.startsWith(FENCE) ? FENCE : "`";
      spans.push({ start: at, end: at + code.length, mark });
      at += code.length;
      return code;
    },
  );
  return spans;
}

/** Where the piece from `from` ends, at or before `max`; null when no cut is safe. */
function cutAt(
  text: string,
  spans: Span[],
  from: number,
  max: number,
): number | null {
  const line = text.lastIndexOf("\n", max);
  if (line > from) return line;
  const space = text.lastIndexOf(" ", max);
  let end = space > from ? space : max;
  // Not inside a control, an escape such as `&lt;`, inline code that fits a
  // piece of its own, a fence's backticks or a surrogate pair.
  const open = text.lastIndexOf("<", end - 1);
  if (open >= from && open > text.lastIndexOf(">", end - 1)) end = open;
  const amp = text.lastIndexOf("&", end - 1);
  if (amp >= from && amp > end - 6 && !text.slice(amp, end).includes(";")) {
    end = amp;
  }
  const inline = spans.find(
    (span) => span.mark === "`" && span.start < end && end < span.end,
  );
  if (inline !== undefined && inline.start > from) end = inline.start;
  // Not between a fence's backticks either; between two pieces of code, or
  // code and text, is a cut like any other.
  while (
    end > from &&
    text[end - 1] === "`" &&
    text[end] === "`" &&
    !spans.some((span) => span.start === end || span.end === end)
  ) {
    end -= 1;
  }
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return end > from ? end : null;
}

// A control, an escape, or one character.
const PIECE = /<[^<>\n]*>|&(?:amp|lt|gt);|[\s\S]/gu;

const WORD = /[\p{L}\p{N}]/u;
// Whether Slack reads the mark at `at` as the end of a bold, italic or
// struck part.
const closesMark = (line: string, at: number) =>
  /\S/.test(line.charAt(at - 1)) && !WORD.test(line.charAt(at + 1));
// Whether it reads it as the start of one, which ends later in the line.
function opensMark(line: string, at: number): boolean {
  if (WORD.test(line.charAt(at - 1)) || !/\S/.test(line.charAt(at + 1))) {
    return false;
  }
  const mark = line.charAt(at);
  let to = line.indexOf(mark, at + 2);
  while (to !== -1 && !closesMark(line, to)) to = line.indexOf(mark, to + 1);
  return to !== -1;
}

/**
 * Escaped mrkdwn as one line that shows at most `max` characters, a longer
 * one ending with "…", and the marks open where it is cut closed again. A
 * link counts by its label and is never cut open.
 */
export function slackOneLine(text: string, max: number): string {
  const line = linkBareUrls(text)
    .trim()
    .replaceAll(FENCE, "`")
    .replace(/\s+/g, " ");
  let kept = "";
  let shown = 0;
  let code = false;
  // The marks open here, the innermost last.
  let marks: string[] = [];
  for (const { 0: piece, index } of line.matchAll(PIECE)) {
    const label = piece.startsWith("<") ? piece.slice(1, -1).split("|") : null;
    shown += label === null ? 1 : [...(label.at(-1) ?? "")].length;
    if (shown > max && kept !== "") {
      return `${kept.trimEnd()}…${code ? "`" : ""}${marks.reverse().join("")}`;
    }
    if (piece === "`") code = !code;
    else if (!code && /^[*_~]$/.test(piece)) {
      const open = marks.lastIndexOf(piece);
      if (open === -1) {
        if (opensMark(line, index)) marks.push(piece);
      } else if (closesMark(line, index)) marks = marks.slice(0, open);
    }
    kept += piece;
  }
  return kept;
}

/**
 * A post's escaped mrkdwn as sections that read as its text did, cut at line
 * ends where it can and inside a long line where it cannot, code cut open
 * closed and opened again. Null when it cannot be cut. `open`: shown whole.
 * Slack may fold a long section otherwise, and folds one a reader opened
 * again each time the post is edited.
 */
export function slackTextSections(
  text: string,
  open = false,
): unknown[] | null {
  const linked = linkBareUrls(text);
  const spans = codeSpans(linked);
  const pieces: string[] = [];
  let from = 0;
  let reopen = "";
  while (reopen.length + linked.length - from > SECTION_TEXT_MAX) {
    // Room for the fence this piece may have to close.
    const room = SECTION_TEXT_MAX - reopen.length - FENCE.length - 1;
    const end = cutAt(linked, spans, from, from + room);
    if (end === null) return null;
    const inside = spans.find((span) => span.start < end && end < span.end);
    const close =
      inside === undefined
        ? ""
        : inside.mark === FENCE
          ? `\n${FENCE}`
          : inside.mark;
    pieces.push(reopen + linked.slice(from, end) + close);
    reopen =
      inside === undefined
        ? ""
        : inside.mark === FENCE
          ? `${FENCE}\n`
          : inside.mark;
    // The section break stands for a line break, and for a space outside
    // code; inside code a space is the code's own.
    const breaks =
      linked[end] === "\n" || (linked[end] === " " && inside === undefined);
    from = breaks ? end + 1 : end;
  }
  pieces.push(reopen + linked.slice(from));
  // A section of nothing but space is refused.
  return pieces
    .filter((piece) => piece.trim() !== "")
    .map((piece) => ({
      type: "section",
      text: { type: "mrkdwn", text: piece, verbatim: true },
      ...(open ? { expand: true } : {}),
    }));
}
