/**
 * The block structure of a Markdown text, line by line, as CommonMark reads
 * it: enough to tell a heading of the document from the same characters in a
 * code block, a list item, a quote or HTML. Link reference definitions are
 * read as paragraphs. `apps/control-host/src/wiring/markdown-lines.test.ts`
 * compares it with a full parser.
 */
export type MarkdownLine = {
  text: string;
  /** Where the line starts in the text, and where the next one does. */
  from: number;
  to: number;
  /**
   * The heading the line starts, outside any list, quote or block, and how
   * many lines it takes: an underlined one has its title above the line.
   * Bold text on a line that opens a paragraph is the lowest.
   */
  heading?: { level: number; title: string; lines: number };
  /** Inside a fenced code block, its fences included. */
  code: boolean;
  /** Of an HTML comment that stands on its own. */
  comment: boolean;
  /** Starts a fence or a comment inside one, whose end was likely left out. */
  reopens: boolean;
  blank: boolean;
};

export type MarkdownLines = {
  lines: MarkdownLine[];
  /**
   * A fence, a comment or HTML that no line closes: the line it starts on,
   * and the fence to close it with when it is one of the document itself.
   */
  unclosed: { at: number; fence: string | null } | null;
};

export const BOLD_LEVEL = 7;

// A person's line can be as long as a body, so no pattern here may read a run
// of spaces more than once; the ends are trimmed first.
const ATX = /^#{1,6}(?=[ \t]|$)/;
const BOLD = /^(?:\*\*|__)([^*_].*?)(?:\*\*|__)[ \t]*:?$/;
const UNDERLINE = /^(=+|-+)[ \t]*$/;
const BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ITEM = /^(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/;
const FENCE = /^(`{3,}|~{3,})(.*)$/;

const BLOCK_TAGS =
  "address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul";
/** What opens an HTML block, and what ends it; null: a blank line does. */
const HTML: readonly [start: RegExp, end: RegExp | null][] = [
  [
    /^<(?:script|pre|textarea|style)(?:\s|>|$)/i,
    /<\/(?:script|pre|textarea|style)>/i,
  ],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [new RegExp(`^</?(?:${BLOCK_TAGS})(?:\\s|/?>|$)`, "i"), null],
];
/** Any other tag alone on its line, which does not end a paragraph. */
const LONE_TAG =
  /^<(?:[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>\s*$/;

/** The column the text of a line starts at, a tab reaching the next fourth. */
function columnsOf(
  text: string,
  start: number,
): { column: number; at: number } {
  let column = start;
  let at = 0;
  for (; text[at] === " " || text[at] === "\t"; at += 1) {
    column += text[at] === "\t" ? 4 - (column % 4) : 1;
  }
  return { column, at };
}

/** A heading's title without the `#`s that may close its line. */
function withoutClosing(title: string): string {
  let end = title.length;
  while (title[end - 1] === "#") end -= 1;
  return end === 0 || /[ \t]/.test(title[end - 1] ?? "")
    ? title.slice(0, end).trimEnd()
    : title;
}

const fenceOf = (rest: string): string | null => {
  const [, marks = "", info = ""] = FENCE.exec(rest) ?? [];
  // A backtick fence's info string has no backtick: that line is inline code.
  return marks === "" || (marks[0] === "`" && info.includes("`"))
    ? null
    : marks;
};

const htmlOf = (rest: string, inParagraph: boolean) => {
  if (!rest.startsWith("<")) return null;
  const block = HTML.find(([start]) => start.test(rest));
  if (block) return { start: block[0], end: block[1] };
  return !inParagraph && LONE_TAG.test(rest)
    ? { start: LONE_TAG, end: null }
    : null;
};

type Leaf =
  | { kind: "fence"; marks: string; at: number }
  | { kind: "html"; end: RegExp | null; at: number; comment: boolean }
  | { kind: "paragraph"; at: number };

export function markdownLines(text: string): MarkdownLines {
  const lines: MarkdownLine[] = [];
  // The open list items, each by the column its content starts at.
  const items: { column: number; empty: boolean }[] = [];
  let leaf: Leaf | null = null;

  const startsBlock = (rest: string) =>
    rest.startsWith(">") ||
    ATX.test(rest) ||
    fenceOf(rest) !== null ||
    htmlOf(rest, true) !== null ||
    BREAK.test(rest) ||
    ITEM.test(rest);

  for (let from = 0; from < text.length; ) {
    const end = /\r\n?|\n/g;
    end.lastIndex = from;
    const ended = end.exec(text);
    const to = ended === null ? text.length : end.lastIndex;
    const line: MarkdownLine = {
      text: text.slice(from, ended?.index ?? text.length),
      from,
      to,
      code: false,
      comment: false,
      reopens: false,
      blank: false,
    };
    const at = lines.push(line) - 1;
    from = to;
    let { column, at: index } = columnsOf(line.text, 0);
    let rest = line.text.slice(index);
    line.blank = rest === "";

    let depth = line.blank ? items.length : 0;
    while (depth < items.length && column >= (items[depth]?.column ?? 0)) {
      depth += 1;
    }
    let base = items[depth - 1]?.column ?? 0;
    if (depth < items.length) {
      // Text right under an item's paragraph goes on with it.
      if (
        leaf?.kind === "paragraph" &&
        (column - base >= 4 || !startsBlock(rest))
      ) {
        continue;
      }
      items.length = depth;
      leaf = null;
    }

    if (leaf?.kind === "fence") {
      line.code = true;
      const close = /^(`{3,}|~{3,})[ \t]*$/.exec(rest)?.[1];
      if (column - base < 4 && close?.startsWith(leaf.marks)) leaf = null;
      else line.reopens = fenceOf(rest)?.startsWith(leaf.marks) ?? false;
      continue;
    }
    if (leaf?.kind === "html") {
      line.comment = leaf.comment;
      line.reopens = leaf.comment && rest.startsWith("<!--");
      if (leaf.end === null ? line.blank : leaf.end.test(line.text)) {
        leaf = null;
      }
      continue;
    }
    if (line.blank) {
      leaf = null;
      // An item that starts with two blank lines holds nothing after them.
      if (items.at(-1)?.empty) items.pop();
      continue;
    }
    const last = items.at(-1);
    if (last) last.empty = false;

    for (;;) {
      if (column - base >= 4) break;
      if (rest.startsWith(">")) {
        leaf = null;
        break;
      }
      const top = items.length === 0;
      const level = ATX.exec(rest)?.[0].length;
      if (level !== undefined) {
        leaf = null;
        const title = withoutClosing(rest.slice(level).trim());
        if (top) line.heading = { level, title, lines: 1 };
        break;
      }
      const marks = fenceOf(rest);
      if (marks !== null) {
        leaf = { kind: "fence", marks, at };
        line.code = true;
        break;
      }
      const html = htmlOf(rest, leaf?.kind === "paragraph");
      if (html !== null) {
        const comment = top && rest.startsWith("<!--");
        line.comment = comment;
        leaf = html.end?.test(rest)
          ? null
          : { kind: "html", end: html.end, at, comment };
        break;
      }
      if (leaf?.kind === "paragraph") {
        const mark = UNDERLINE.exec(rest)?.[1];
        const first = lines[leaf.at];
        if (mark !== undefined && first) {
          if (top) {
            first.heading = {
              level: mark.startsWith("=") ? 1 : 2,
              title: lines
                .slice(leaf.at, at)
                .map((one) => one.text.trim())
                .join("\n"),
              lines: at - leaf.at + 1,
            };
          }
          leaf = null;
          break;
        }
      }
      if (BREAK.test(rest)) {
        leaf = null;
        break;
      }
      const item = ITEM.exec(rest);
      const content = item && rest.slice(item[0].length);
      // Each item on one line reads the rest of it again.
      const starts =
        item !== null &&
        items.length < 100 &&
        !(
          leaf?.kind === "paragraph" &&
          (content?.trim() === "" || ![undefined, "1"].includes(item[1]))
        );
      if (!starts || content === null) {
        if (leaf !== null) break;
        leaf = { kind: "paragraph", at };
        const bold = top ? BOLD.exec(rest.trimEnd())?.[1] : undefined;
        if (bold !== undefined) {
          line.heading = { level: BOLD_LEVEL, title: bold, lines: 1 };
        }
        break;
      }
      leaf = null;
      const after = column + item[0].length;
      const next = columnsOf(content, after);
      const empty = content.trim() === "";
      // Five columns or more are an indented code block one column in.
      base = empty || next.column - after > 4 ? after + 1 : next.column;
      items.push({ column: base, empty });
      if (empty) break;
      column = next.column;
      index = next.at;
      rest = content.slice(index);
    }
  }
  const open: Leaf | null = leaf;
  return {
    lines,
    unclosed:
      open === null ||
      open.kind === "paragraph" ||
      (open.kind === "html" && open.end === null)
        ? null
        : {
            at: open.at,
            fence:
              open.kind === "fence" && items.length === 0 ? open.marks : null,
          },
  };
}
