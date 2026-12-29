import type { Ink, Run } from "./command-lines.ts";

/*
 * What a command printed, cut into lines and coloured by what it is: a diff,
 * JSON, a numbered file, a log, or text with a terminal's own colours.
 */

export type OutputInk = Ink | "number" | "failure" | "warning" | "bold";

export interface OutputRun {
  readonly text: string;
  readonly ink?: OutputInk | undefined;
  readonly bold?: boolean | undefined;
}

export type OutputLine =
  | {
      readonly kind: "text";
      readonly runs: readonly OutputRun[];
      readonly diff?: "file" | "meta" | "place" | "added" | "removed";
    }
  | OutputCut;

/** The record left this many characters out here, of `total` when it says. */
export interface OutputCut {
  readonly kind: "cut";
  readonly characters: number;
  readonly total: number | null;
}

export interface Output {
  /** What `Exit code N` on the first line said. */
  readonly exitCode: number | null;
  readonly lines: readonly OutputLine[];
  /** Columns that line up: kept in line, sliding sideways. */
  readonly columns: boolean;
  /** Its text as drawn, for how long it is. */
  readonly shown: string;
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[([0-9;]*)([A-Za-z])`, "g");
const CUT = /^\.{3} \[(\d+)(?: of (\d+))? characters truncated\] \.{3}$/;
const TIME =
  /^(\[?\d{4}-\d\d-\d\d[T ][\d:.,]+(?:Z|[+-]\d\d:?\d\d)?\]?|\[?\d\d:\d\d:\d\d(?:[.,]\d+)?\]?)/;
const LEVEL = /\b(?:(ERROR|FATAL|FAIL(?:ED)?)|(WARN(?:ING)?))\b/;
const JSON_PIECE =
  /("(?:[^"\\]|\\.)*")(:)?|(-?\d[\d.eE+-]*|true|false|null)\b|([{}[\],:]+)/g;
/** An array's columns are not kept in line past this width. */
const WIDEST = 200;

const TERMINAL: Readonly<Record<number, OutputInk>> = {
  0: "quiet",
  1: "failure",
  2: "string",
  3: "warning",
  4: "name",
  5: "option",
  6: "name",
  7: "quiet",
};

/** About how many lines a text takes in a box of ninety letters. */
export const linesTaken = (text: string): number =>
  text
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 90)), 0);

function prettyJson(text: string): string | null {
  if (!/^\s*[[{]/.test(text)) return null;
  try {
    const value: unknown = JSON.parse(text);
    const pretty =
      typeof value === "object" ? JSON.stringify(value, null, 2) : null;
    // A number too long for JavaScript, or a key said twice, would come back
    // as something else than what was printed.
    const bare = (json: string) => json.replace(/\s+/g, "");
    return pretty !== null && bare(pretty) === bare(text) ? pretty : null;
  } catch {
    return null;
  }
}

function jsonRuns(line: string): OutputRun[] {
  const runs: OutputRun[] = [];
  let from = 0;
  const plain = (to: number) => {
    if (to > from) runs.push({ text: line.slice(from, to) });
  };
  for (const piece of line.matchAll(JSON_PIECE)) {
    const [all, quoted, colon, value] = piece;
    plain(piece.index);
    if (quoted !== undefined)
      runs.push({ text: quoted, ink: colon ? "name" : "string" });
    if (colon) runs.push({ text: colon, ink: "quiet" });
    if (quoted === undefined)
      runs.push({ text: all, ink: value === undefined ? "quiet" : "option" });
    from = piece.index + all.length;
  }
  plain(line.length);
  return runs;
}

/** A terminal's colours, which stay on until they are turned off. */
interface Pen {
  ink?: OutputInk | undefined;
  bold?: boolean | undefined;
}

function terminalRuns(line: string, pen: Pen): OutputRun[] {
  const runs: OutputRun[] = [];
  let from = 0;
  const put = (to: number) => {
    if (to > from) runs.push({ text: line.slice(from, to), ...pen });
  };
  for (const code of line.matchAll(ANSI)) {
    put(code.index);
    from = code.index + code[0].length;
    if (code[2] !== "m") continue;
    for (const one of (code[1] || "0").split(";").map(Number)) {
      if (one === 0) {
        pen.ink = undefined;
        pen.bold = undefined;
      } else if (one === 1) pen.bold = true;
      else if (one === 2) pen.ink = "quiet";
      else if (one === 22) pen.bold = undefined;
      else if (one === 39) pen.ink = undefined;
      else if ((one >= 30 && one <= 37) || (one >= 90 && one <= 97))
        pen.ink = TERMINAL[one % 10];
    }
  }
  put(line.length);
  return runs;
}

function logRuns(line: string): OutputRun[] {
  const time = TIME.exec(line)?.[0] ?? "";
  const runs: OutputRun[] = time ? [{ text: time, ink: "quiet" }] : [];
  const rest = line.slice(time.length);
  const level = LEVEL.exec(rest);
  if (!level) return rest ? [...runs, { text: rest }] : runs;
  const end = level.index + level[0].length;
  const ink: OutputInk = level[1] === undefined ? "warning" : "failure";
  return [
    ...runs,
    { text: rest.slice(0, level.index) },
    { text: level[0], ink, bold: true },
    { text: rest.slice(end) },
  ].filter((run) => run.text !== "");
}

/** Whether three lines in a row have a column that starts at one place. */
function hasColumns(lines: readonly string[]): boolean {
  let run = 0;
  let last: ReadonlySet<number> | null = null;
  for (const line of lines) {
    const starts = new Set(
      [...line.matchAll(/\S( {2,}|\t+)(?=\S)/g)].map(
        (gap) => gap.index + gap[0].length,
      ),
    );
    const before = last;
    run = before && [...starts].some((at) => before.has(at)) ? run + 1 : 0;
    if (run >= 2)
      return Math.max(...lines.map((each) => each.length)) <= WIDEST;
    last = starts.size > 0 ? starts : null;
  }
  return false;
}

function diffKind(line: string) {
  if (/^diff --git /.test(line)) return "file";
  if (
    /^(index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line)
  )
    return "meta";
  if (line.startsWith("@@")) return "place";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return undefined;
}

export function readOutput(text: string): Output {
  let body = text.replace(/\r\n?/g, "\n");
  const code = /^Exit code (\d+)(?:\n|$)/.exec(body);
  if (code) body = body.slice(code[0].length);
  const exitCode = code ? Number(code[1]) : null;
  if (/^\s*(\(Bash completed with no output\))?\s*$/.test(body))
    return { exitCode, lines: [], columns: false, shown: "" };

  const pretty = prettyJson(body);
  const shown = pretty ?? body.replace(/^\n+|\s+$/g, "");
  const lines = shown.split("\n");
  const bare = lines.map((line) => line.replace(ANSI, ""));
  const numbered =
    pretty === null &&
    bare.length > 2 &&
    bare.slice(0, 3).every((line) => /^\s*\d+(→|\t)/.test(line));
  const pen: Pen = {};
  let diff = false;
  return {
    exitCode,
    shown,
    columns: pretty === null && !numbered && hasColumns(bare),
    lines: lines.map((line, index): OutputLine => {
      const plain = bare[index] ?? "";
      const cut = CUT.exec(plain.trim());
      if (cut)
        return {
          kind: "cut",
          characters: Number(cut[1]),
          total: cut[2] === undefined ? null : Number(cut[2]),
        };
      if (pretty !== null) return { kind: "text", runs: jsonRuns(line) };
      if (numbered) {
        const number = /^\s*\d+(→|\t)/.exec(line)?.[0] ?? "";
        const runs: OutputRun[] = [
          { text: number, ink: "number" },
          { text: line.slice(number.length) },
        ];
        return { kind: "text", runs: runs.filter((run) => run.text !== "") };
      }
      if (/^diff --git |^@@ /.test(plain)) diff = true;
      const after = lines[index + 1] ?? "";
      if (diff && !plain.trim() && !/^([ +-]|diff|@@)/.test(after))
        diff = false;
      const kind = diff ? diffKind(plain) : undefined;
      const coloured = line !== plain || pen.ink || pen.bold;
      return {
        kind: "text",
        runs:
          diff || coloured
            ? terminalRuns(line, pen)
            : (logRuns(line) as readonly Run[]),
        ...(kind === undefined ? {} : { diff: kind }),
      };
    }),
  };
}
