import { CHART_MARK } from "@werft-ai/contracts";
import { chartOf, SLACK_CHART_MAX, type SlackChart } from "./slack-chart.ts";
import { isSafeUrl, mapCodeAndText } from "./slack-presentation.ts";

// Code, links and URLs are swapped for these tokens while the rest is
// rewritten, so no rule reaches into them and a table can be read whole even
// when a cell holds code.
const OPEN = "\uE000";
const CLOSE = "\uE001";
const TOKEN = /\uE000(\d+)\uE001/g;
// A table lifted out for a block of its own leaves this line behind.
const TABLE_OPEN = "\uE002";
const TABLE_CLOSE = "\uE003";
const TABLE_MARK = /\n?\uE002(\d+)\uE003\n?/;

// Slack formats `*x*` and `~x~` only next to a space or punctuation, and not
// right before a bracket that opens; a zero-width space in between is enough
// (checked in 94soon-dev, 2026-11-02).
const ZWSP = "\u200B";
const WORD = /[\p{L}\p{N}]/u;
const OPENS = /[\p{Ps}\p{Pi}]/u;
// What may come right after a closing marker as it is.
const AFTER_MARKER = /^(?:$|[\s\u200B\p{Pe}\p{Pf}\p{Po}\p{Pd}\p{Pc}~])/u;

// Slack turns ▪, ▫ and ☑ into emoji; these stay text.
const BULLETS = ["•", "◦", "▸"];
const INDENT = "    ";

type Kept = {
  keep(text: string): string;
  get(token: string): string | undefined;
  restore(text: string): string;
};

function keeper(): Kept {
  const items: string[] = [];
  const restore = (text: string): string => {
    let output = text;
    // A kept item can hold tokens of its own, a link label with code in it.
    while (output.includes(OPEN)) {
      output = output.replace(
        TOKEN,
        (_whole, index: string) => items[Number(index)] ?? "",
      );
    }
    return output;
  };
  return {
    keep(text) {
      items.push(text);
      return `${OPEN}${items.length - 1}${CLOSE}`;
    },
    get(token) {
      const index = /^\uE000(\d+)\uE001$/.exec(token)?.[1];
      return index === undefined ? undefined : items[Number(index)];
    },
    restore,
  };
}

/** GitHub's `` spans; Slack would read them as empty code pairs. */
function keepDoubleBacktickSpans(text: string, kept: Kept): string {
  // The inner text cannot cross another `` run, so each search stops there.
  return text.replace(/(?<!`)``(?!`)(?:[^`\n]|`(?!`))+?``(?!`)/g, (span) =>
    kept.keep(span),
  );
}

/** A URL runs to the next space, so only the last word can hold one. */
function endsInUrl(text: string): boolean {
  // Split, not a search anchored at the end, which rescans from every start.
  return /\bhttps?:\/\/\S/i.test(text.split(/\s/).at(-1) ?? "");
}

/**
 * Slack finds URLs itself and reads one on to the next space, past a closing
 * backtick or fence, so a URL that ends the code is cut off from what follows.
 * Code is split as escapeSlackControls splits it, so both agree on what Slack
 * shows as code.
 */
function guardCodeUrls(text: string): string {
  let position = 0;
  return mapCodeAndText(
    text,
    (part) => {
      position += part.length;
      return part;
    },
    (code) => {
      position += code.length;
      if (code.startsWith("```")) {
        const body = code.slice(0, -3);
        return endsInUrl(body) ? `${body}\n\`\`\`` : code;
      }
      const next = text[position];
      return next !== undefined &&
        next !== ZWSP &&
        !/[\s\p{P}]/u.test(next) &&
        endsInUrl(code.slice(1, -1))
        ? `${code}${ZWSP}`
        : code;
    },
  );
}

/** A `~~~` fence becomes a ``` fence; Slack knows only that one. */
function keepTildeFences(text: string, kept: Kept): string {
  const lines = text.split("\n");
  const output: string[] = [];
  // The longest closing fence at or below each line: an opener longer than
  // what remains below has no close and need not look.
  const longestBelow = new Array<number>(lines.length + 1).fill(0);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const fence = /^ {0,3}(~{3,})\s*$/.exec(lines[index] ?? "")?.[1];
    longestBelow[index] = Math.max(
      fence?.length ?? 0,
      longestBelow[index + 1] ?? 0,
    );
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const open = /^ {0,3}(~{3,})/.exec(line)?.[1];
    let close = -1;
    if (open !== undefined && open.length <= (longestBelow[index + 1] ?? 0)) {
      for (let next = index + 1; next < lines.length; next += 1) {
        const fence = /^ {0,3}(~{3,})\s*$/.exec(lines[next] ?? "")?.[1];
        if (fence !== undefined && fence.length >= open.length) {
          close = next;
          break;
        }
      }
    }
    if (close === -1) {
      output.push(line);
      continue;
    }
    const body = lines.slice(index + 1, close).join("\n");
    // A body holding ``` cannot become a ``` fence, so it stays as written.
    output.push(
      kept.keep(
        kept.restore(body).includes("```")
          ? lines.slice(index, close + 1).join("\n")
          : `\`\`\`\n${body}\n\`\`\``,
      ),
    );
    index = close;
  }
  return output.join("\n");
}

const LINK =
  /!?\[([^[\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)/g;
/** A link to nowhere is its label. */
const EMPTY_LINK = /!?\[([^[\]\n]+)\]\(\s*\)/g;
const CONTROL = /<[^<>\n]+>/g;
const BARE_URL = /\bhttps?:\/\/[^\s<>]+/g;

/**
 * Trailing punctuation belongs to the sentence, and so does everything from a
 * `)` the URL never opened: `(https://a.b/c)에` has a particle right after it.
 */
export function urlEnd(url: string): number {
  let open = 0;
  let end = 0;
  for (; end < url.length; end += 1) {
    if (url[end] === "(") open += 1;
    else if (url[end] === ")" && --open < 0) break;
  }
  while (end > 0 && /[*~_.,;:!?'"]/.test(url[end - 1] ?? "")) end -= 1;
  return end;
}

type Inline = { links: "slack" | "plain"; marks: "convert" | "strip" };

function wrap(text: string, pattern: RegExp, marker: string): string {
  return text.replace(
    pattern,
    (whole, inner: string, offset: number, all: string) => {
      const before = all[offset - 1];
      const after = all[offset + whole.length] ?? "";
      const lead = before !== undefined && WORD.test(before) ? ZWSP : "";
      const trail = AFTER_MARKER.test(after) ? "" : ZWSP;
      return `${lead}${marker}${inner}${marker}${trail}`;
    },
  );
}

// The inner text may not hold its own marker, so a search for the close stops
// at the next marker instead of running to the end of the line.
const BOLD = /\*\*(?![\s*])([^*\n]*[^\s*])\*\*/g;
const STRIKE = /~~(?![\s~])([^~\n]*[^\s~])~~/g;

// One `*` on each side is left as written, which Slack formats too.
const EMPHASIS = /(?<![*\\])\*(?![\s*])([^*\n]*[^\s*])\*(?!\*)/g;
const CJK = /[\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}]/u;

/**
 * `*x*` with CJK text right at it, set apart as `wrap` does. Not where the `*`
 * may be a times sign: one inside a word, or between a word and a bracket.
 */
function setEmphasisApart(text: string): string {
  return text.replace(
    EMPHASIS,
    (whole, inner: string, offset: number, all: string) => {
      const before = all[offset - 1] ?? "";
      const after = all[offset + whole.length] ?? "";
      const lead = WORD.test(before);
      if (lead && (!CJK.test(before) || /^[\p{L}\p{N}([{（［｛]/u.test(inner)))
        return whole;
      const trail = CJK.test(after) || OPENS.test(after) ? ZWSP : "";
      return `${lead ? ZWSP : ""}${whole}${trail}`;
    },
  );
}

function marks(text: string, mode: Inline["marks"]): string {
  if (mode === "strip") return text.replace(BOLD, "$1").replace(STRIKE, "$1");
  return wrap(wrap(setEmphasisApart(text), BOLD, "*"), STRIKE, "~");
}

function inline(text: string, kept: Kept, mode: Inline): string {
  const linked = text
    // Here, not where `` spans are kept, so one inside a fence stays as written.
    // A URL needs a span Slack reads as code for guardCodeUrls to protect it.
    .replace(/\d+/g, (token) => {
      const inner = /^``([^`]+)``$/.exec(kept.get(token) ?? "")?.[1];
      return inner !== undefined && endsInUrl(inner)
        ? kept.keep(`\`${inner}\``)
        : token;
    })
    .replace(EMPTY_LINK, "$1")
    .replace(LINK, (_whole, label: string, url: string) => {
      const shown = marks(label, mode.marks);
      // Slack refuses a link whose label holds a control or code.
      if (
        mode.links === "plain" ||
        !isSafeUrl(url) ||
        /[<>|\uE000]/.test(label)
      ) {
        return kept.keep(label === url ? url : `${shown} (${url})`);
      }
      return kept.keep(label === url ? `<${url}>` : `<${url}|${shown}>`);
    })
    .replace(CONTROL, (control) => kept.keep(control))
    .replace(BARE_URL, (url) => {
      const end = urlEnd(url);
      return kept.keep(url.slice(0, end)) + url.slice(end);
    });
  return marks(linked, mode.marks);
}

const BODY: Inline = { links: "slack", marks: "convert" };
const HEADING: Inline = { links: "slack", marks: "strip" };
const CELL: Inline = { links: "plain", marks: "strip" };

function splitRow(line: string): string[] {
  const trimmed = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, "|"));
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index];
  const rule = lines[index + 1];
  return (
    header !== undefined &&
    rule !== undefined &&
    header.includes("|") &&
    rule.includes("|") &&
    splitRow(rule).every((cell) => /^:?-+:?$/.test(cell.trim())) &&
    splitRow(header).length === splitRow(rule).length
  );
}

function isTableRow(line: string): boolean {
  return (
    line.includes("|") && !/^\s*(>|#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s)/.test(line)
  );
}

/** A table block cell is plain text, so its code shows without the backticks. */
function cellText(cell: string, kept: Kept): string {
  const text = inline(cell, kept, CELL).replace(/\uE000\d+\uE001/g, (token) => {
    const code = kept.get(token) ?? token;
    return /^`[^`]|^``(?!`)/.test(code)
      ? kept.restore(code).replace(/^(`+) ?([\s\S]*?) ?\1$/, "$2")
      : token;
  });
  // A literal ``` would open a code block in the text around it.
  return kept
    .restore(text)
    .trim()
    .replace(/`(?=`)/g, `\`${ZWSP}`);
}

const NAME_MAX = 40;

/**
 * One line per row,`*first cell* — second · third`, for a table Slack cannot
 * show as a table block. Each cell after the first carries its column's name,
 * so a blank cell cannot swap places with its neighbour.
 */
function renderRowList(rows: readonly string[][], kept: Kept): string {
  // Cells past the header's count are dropped, as GitHub does.
  const columns = rows[0]?.length ?? 0;
  // A long header is cut so it cannot be repeated into every row at full size.
  // Cut as plain text: a cut inside a kept token would never restore.
  const names = (rows[0] ?? []).map((cell) =>
    Array.from(cellText(cell, kept)).slice(0, NAME_MAX).join(""),
  );
  const lines = (rows.length > 1 ? rows.slice(1) : rows).map((row) => {
    const cells = row
      .slice(0, columns)
      .map((cell) => inline(cell, kept, CELL).trim());
    const first = cells[0];
    // An empty cell is left out, so the others keep their column's name.
    const rest = cells
      .slice(1)
      .map((cell, index) =>
        cell === ""
          ? ""
          : rows.length > 1 && names[index + 1]
            ? `${names[index + 1]}: ${cell}`
            : cell,
      )
      .filter((cell) => cell !== "");
    if (first === undefined || (first === "" && rest.length === 0)) return "";
    const lead = first === "" ? "" : `*${first}*`;
    if (rest.length === 0) return lead;
    return lead === "" ? rest.join(" · ") : `${lead} — ${rest.join(" · ")}`;
  });
  return lines.filter((line) => line !== "").join("\n");
}

/** What Slack's table block takes in one message (docs.slack.dev, table block). */
export const SLACK_TABLE_MAX = { rows: 100, columns: 20, characters: 10_000 };

export type SlackTable = { rows: string[][] };

type LiftedTable = { table: SlackTable } | { chart: SlackChart };

export const GOOGLE_FILE_KINDS = [
  "spreadsheets",
  "presentation",
  "document",
] as const;
export type GoogleFileLink = {
  kind: (typeof GOOGLE_FILE_KINDS)[number];
  url: string;
};
type Lifted = LiftedTable | { google: GoogleFileLink };

/** A line that is a link to a file of Google's and nothing else. */
const GOOGLE_FILE_LINE = new RegExp(
  `^\\[([^\\]]+)\\]\\((https://docs\\.google\\.com/(${GOOGLE_FILE_KINDS.join("|")})/d/[A-Za-z0-9_-]+(?:[/?#][A-Za-z0-9_\\-./?=&#%]*)?)\\)$`,
);

/** A label that says to open it in Google and nothing of which file it is. */
const OPENS_ONLY =
  /^(?:open (?:it |this )?(?:in|with) )?(?:google|구글) ?(?:sheets?|slides?|docs?|시트|스프레드시트|슬라이드|프레젠테이션|문서|スプレッドシート|シート|スライド|ドキュメント)(?:(?:에서|로|で)? ?(?:열기|보기|開く|見る)|を開く)?$/i;

function fitsTableBlock(rows: readonly string[][]): boolean {
  const columns = rows[0]?.length ?? 0;
  return (
    columns >= 1 &&
    columns <= SLACK_TABLE_MAX.columns &&
    rows.length <= SLACK_TABLE_MAX.rows &&
    rows.reduce(
      (sum, row) => sum + row.reduce((cells, cell) => cells + cell.length, 0),
      0,
    ) <= SLACK_TABLE_MAX.characters
  );
}

/** Drops a closing `##` run; a scan, since a regex backtracks on long spaces. */
function headingTitle(rest: string): string {
  const title = rest.trimEnd();
  let end = title.length;
  while (end > 0 && title[end - 1] === "#") end -= 1;
  const closing =
    end < title.length && (end === 0 || /\s/.test(title[end - 1] ?? ""));
  return closing ? title.slice(0, end).trimEnd() : title;
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;

function convertLines(
  text: string,
  kept: Kept,
  lifted: Lifted[] | null,
): string {
  const lines = text.split("\n");
  const output: string[] = [];
  let indents: number[] = [];
  let charted: { kind: string; title: string; from: number } | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] ?? "";

    if (isTableStart(lines, index)) {
      const rows = [splitRow(line)];
      index += 2;
      while (index < lines.length && isTableRow(lines[index] ?? "")) {
        rows.push(splitRow(lines[index] ?? ""));
        index += 1;
      }
      index -= 1;
      indents = [];
      const chart = charted;
      charted = null;
      // One table block fits a message for certain; later tables are lists.
      // The size is checked before the grid is built, so a sparse table
      // thousands of cells wide is never expanded.
      const columns = rows[0]?.length ?? 0;
      if (
        lifted !== null &&
        columns <= SLACK_TABLE_MAX.columns &&
        rows.length <= SLACK_TABLE_MAX.rows
      ) {
        const plain = rows.map((row) =>
          Array.from(
            { length: columns },
            (_, column) => cellText(row[column] ?? "", kept) || "—",
          ),
        );
        const drawn =
          chart !== null &&
          lifted.filter((part) => "chart" in part).length <
            SLACK_CHART_MAX.charts
            ? chartOf(chart.kind, chart.title, plain)
            : null;
        if (drawn !== null) {
          // The chart says its title itself.
          output.length = chart?.from ?? output.length;
          lifted.push({ chart: drawn });
        } else if (
          fitsTableBlock(plain) &&
          !lifted.some((part) => "table" in part)
        ) {
          lifted.push({ table: { rows: plain } });
        } else {
          output.push(renderRowList(rows, kept));
          continue;
        }
        output.push(`${TABLE_OPEN}${lifted.length - 1}${TABLE_CLOSE}`);
        continue;
      }
      output.push(renderRowList(rows, kept));
      continue;
    }

    const google = lifted === null ? null : GOOGLE_FILE_LINE.exec(line.trim());
    if (lifted !== null && google !== null) {
      const [, label, url, kind] = google as unknown as [
        string,
        string,
        string,
        GoogleFileLink["kind"],
      ];
      // The button is in Werft's words, so which file it opens stays above it.
      if (!OPENS_ONLY.test(label.trim())) output.push(label);
      lifted.push({ google: { kind, url } });
      output.push(`${TABLE_OPEN}${lifted.length - 1}${TABLE_CLOSE}`);
      indents = [];
      continue;
    }

    const asked = CHART_MARK.exec(line);
    if (asked !== null) {
      line = line.replace(CHART_MARK, "").trimEnd();
      const next = lines[index + 1]?.trim() === "" ? index + 2 : index + 1;
      if (isTableStart(lines, next)) {
        const title = headingTitle(line.replace(/^ {0,3}#{1,6}[ \t]+/, ""));
        charted = {
          kind: asked[1] ?? "",
          from: output.length,
          title: cellText(title, kept).replace(/[*_~]/g, "").trim(),
        };
      }
    }

    const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(line);
    if (heading?.[1] !== undefined && heading[1].trim() !== "") {
      output.push(`*${inline(headingTitle(heading[1]), kept, HEADING)}*`);
      indents = [];
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item !== null) {
      const indent = (item[1] ?? "").replace(/\t/g, INDENT).length;
      while (indents.length > 0 && (indents.at(-1) ?? 0) > indent)
        indents.pop();
      if (indents.length === 0 || (indents.at(-1) ?? 0) < indent) {
        indents.push(indent);
      }
      const level = indents.length - 1;
      const marker = item[2] ?? "-";
      let rest = item[3] ?? "";
      let bullet = /\d/.test(marker)
        ? marker
        : (BULLETS[level % BULLETS.length] ?? "•");
      const task = /^\[([ xX])\]\s+/.exec(rest);
      if (task !== null && !/\d/.test(marker)) {
        bullet += task[1] === " " ? " ☐" : " ☒";
        rest = rest.slice(task[0].length);
      }
      output.push(
        `${INDENT.repeat(level)}${bullet} ${inline(rest, kept, BODY)}`,
      );
      continue;
    }

    // Blank and indented lines stay inside a list; text at the margin ends it.
    if (/^\S/.test(line)) indents = [];
    output.push(inline(line, kept, BODY));
  }
  return output.join("\n");
}

function convert(markdown: string, lifted: Lifted[] | null): string {
  const kept = keeper();
  const spans = keepDoubleBacktickSpans(markdown, kept);
  const masked = mapCodeAndText(
    spans,
    (text) => text,
    (code) => kept.keep(code.replace(/^```[\w+#.-]+\n/, "```\n")),
  );
  return guardCodeUrls(
    kept.restore(convertLines(keepTildeFences(masked, kept), kept, lifted)),
  );
}

function hasReserved(markdown: string): boolean {
  return [OPEN, CLOSE, TABLE_OPEN, TABLE_CLOSE].some((mark) =>
    markdown.includes(mark),
  );
}

/**
 * Rewrites the GitHub-style Markdown a model writes into Slack mrkdwn: bold,
 * strikethrough, headings, links, nested lists and tables. Code spans and
 * blocks keep their text; a fence only loses its language tag, which Slack
 * would show as the first line. A table becomes one line per row.
 */
export function markdownToSlackMrkdwn(markdown: string): string {
  return hasReserved(markdown) ? markdown : convert(markdown, null);
}

export type SlackPart = { text: string } | Lifted;

/**
 * The same conversion with the first table that fits a Slack table block,
 * those asked for as charts, and links to Google files on lines of their own
 * lifted out of the text, so the text around them and each of them can be
 * sent as separate blocks. Null when there is none.
 */
export function markdownToSlackParts(markdown: string): SlackPart[] | null {
  if (hasReserved(markdown)) return null;
  const lifted: Lifted[] = [];
  const pieces = convert(markdown, lifted).split(TABLE_MARK);
  if (lifted.length === 0) return null;
  // Split on a mark that holds its number: text, number, text, and so on.
  return pieces.flatMap((piece, index): SlackPart[] => {
    const part = index % 2 === 1 ? lifted[Number(piece)] : undefined;
    if (part !== undefined) return [part];
    return piece.trim() === "" ? [] : [{ text: piece }];
  });
}
