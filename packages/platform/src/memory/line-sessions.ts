import { alignLines, type mergeMemoryLines } from "./index-merge.ts";
import { alikeLines } from "./line-likeness.ts";
import { memoryLineText } from "./removed-lines.ts";

/** A line of a memory file, with the sessions that wrote or changed it. */
export type MemoryLine = {
  text: string;
  /** Empty for one a person wrote, or that says nothing. */
  of: readonly string[];
  /**
   * Told again while the same words were hidden: where those are shown, this
   * one is left out.
   */
  again?: boolean;
};

/**
 * The same of a whole body, beside it: each line's places in `sessions`, after
 * a -1 for one told again.
 */
export type StoredLineSessions = { sessions: string[]; lines: number[][] };

const AGAIN = -1;
const NONE: ReadonlySet<string> = new Set();
const FENCE = /^---\r?$/;

export function storedLineSessions(
  lines: readonly MemoryLine[],
): StoredLineSessions {
  const places = new Map<string, number>();
  const stored = lines.map(({ of, again }) => {
    const at = of.map((session) => {
      const place = places.get(session) ?? places.size;
      places.set(session, place);
      return place;
    });
    return again ? [AGAIN, ...at] : at;
  });
  return { sessions: [...places.keys()], lines: stored };
}

export const memoryLinesOf = (
  body: string,
  { sessions, lines }: StoredLineSessions,
): MemoryLine[] =>
  body.split("\n").map((text, at) => {
    const places = lines[at] ?? [];
    return {
      text,
      of: places.flatMap((place) => sessions[place] ?? []),
      ...(places[0] === AGAIN ? { again: true } : {}),
    };
  });

export const memoryBodyOf = (lines: readonly MemoryLine[]): string =>
  lines.map(({ text }) => text).join("\n");

const isHidden = (line: MemoryLine, hidden: ReadonlySet<string>) =>
  line.of.some((session) => hidden.has(session));

/** Where the front matter ends; -1 for a file with none. */
function headEnd(lines: readonly { text: string }[]): number {
  if (!FENCE.test(lines[0]?.text ?? "")) return -1;
  return lines.findIndex(({ text }, at) => at > 0 && FENCE.test(text));
}

/** The lines that stay, as a file; null when they say nothing below its head. */
function staying(
  lines: readonly MemoryLine[],
  stays: (line: MemoryLine) => boolean,
): readonly MemoryLine[] | null {
  if (lines.every(stays)) return lines;
  const end = headEnd(lines);
  const says = (line: MemoryLine) =>
    stays(line) && memoryLineText(line.text) !== null;
  const head = lines.slice(1, Math.max(end, 1)).some(says);
  const kept = lines.filter((line, at) =>
    at <= end && (at === 0 || at === end) ? head : stays(line),
  );
  return lines.slice(end + 1).some(says) ? kept : null;
}

/**
 * The file without what the sessions of `hidden` wrote or changed; null when
 * nothing of it is left to show.
 */
export function shownMemoryBody(
  lines: readonly MemoryLine[],
  hidden: ReadonlySet<string>,
): string | null {
  const said = new Set(
    lines.flatMap((line) =>
      isHidden(line, hidden) || line.again ? [] : [line.text.trim()],
    ),
  );
  const shown = staying(
    lines,
    (line) =>
      !isHidden(line, hidden) && !(line.again && said.has(line.text.trim())),
  );
  return shown && memoryBodyOf(shown);
}

/** The same with those lines deleted for good, every other one kept. */
export const withoutMemoryLines = (
  lines: readonly MemoryLine[],
  deleted: ReadonlySet<string>,
): readonly MemoryLine[] | null =>
  staying(lines, (line) => !isHidden(line, deleted));

/** Whether some line of the file is hidden by `hidden`. */
export const hidesMemoryLine = (
  lines: readonly MemoryLine[],
  hidden: ReadonlySet<string>,
): boolean => lines.some((line) => isHidden(line, hidden));

/** The hidden lines of the file alone, as a file. */
export function hiddenMemoryLines(
  lines: readonly MemoryLine[],
  hidden: ReadonlySet<string>,
): MemoryLine[] {
  const end = headEnd(lines);
  const of = (part: readonly MemoryLine[]) =>
    part.filter((line) => isHidden(line, hidden));
  const head = of(lines.slice(0, end + 1));
  const fence = lines[0] as MemoryLine;
  return [
    ...(head.length === 0 ? [] : [fence, ...head, fence]),
    ...of(lines.slice(end + 1)),
    { text: "", of: [] },
  ];
}

/**
 * Bodies in which each line left out of a session's copy is told from one
 * that reads the same: it ends in a mark no stored text can hold. So the
 * two are merged as two lines, and what a line is from is known again after.
 */
export class MarkedLines {
  readonly #marks: MemoryLine[] = [];
  readonly #places = new Map<string, number>();
  readonly #leftOut: ReadonlySet<string>;

  constructor(leftOut: ReadonlySet<string>) {
    this.#leftOut = leftOut;
  }

  body(lines: readonly MemoryLine[]): string {
    return lines
      .map((line) => {
        if (!isHidden(line, this.#leftOut)) return line.text;
        const key = JSON.stringify([line.text, line.of, line.again ?? false]);
        const place = this.#places.get(key) ?? this.#marks.length;
        if (place === this.#marks.length) {
          this.#places.set(key, place);
          this.#marks.push(line);
        }
        return `${line.text}\0${place}`;
      })
      .join("\n");
  }

  /** Each line, with what is known of a marked one. */
  read(body: string): (MemoryLine | string)[] {
    return body.split("\n").map((text) => {
      const at = text.indexOf("\0");
      return at === -1
        ? text
        : (this.#marks[Number(text.slice(at + 1))] as MemoryLine);
    });
  }

  /** The lines of the body that are not marked. */
  unmarked(body: string): string {
    return this.read(body)
      .filter((line) => typeof line === "string")
      .join("\n");
  }

  bare(body: string): string {
    return this.read(body)
      .map((line) => (typeof line === "string" ? line : line.text))
      .join("\n");
  }

  /**
   * A session's copy with the lines left out of it back where they stood in
   * `from`, the file its copy was made of; at the end where the two cannot be
   * lined up.
   */
  putBack(
    from: readonly MemoryLine[],
    mine: string,
    merge: typeof mergeMemoryLines,
  ): string {
    if (!hidesMemoryLine(from, this.#leftOut)) return mine;
    const merged = merge({
      current: this.body(from),
      base: shownMemoryBody(from, this.#leftOut) ?? "",
      mine,
    });
    if (merged !== null) return merged.body;
    const left = this.body(hiddenMemoryLines(from, this.#leftOut));
    return `${mine.replace(/\n?$/, "\n")}${left}`;
  }
}

/** What the folders held before a turn, as far as its session was shown it. */
export type LinesBefore = {
  /** What each line there was from, by what it says. */
  known: ReadonlyMap<string, readonly string[]>;
  /** The lines the turn took out of its files. */
  gone: readonly { text: string; of: readonly string[] }[];
};

const union = (sets: Iterable<readonly string[]>): string[] => [
  ...new Set([...sets].flat()),
];

/**
 * What each line of a file is from, once `who` (a session, or null for a
 * person) has left it as `next`. A line `current` has at its place stays from
 * what it was; one moved or copied is from what those words were; one that
 * reads much like a line taken out follows that one too; any other is of
 * `who` alone. A line of `next` that was left out of the copy says itself
 * what it is from.
 */
export function followMemoryLines(input: {
  next: readonly (MemoryLine | string)[];
  current: readonly MemoryLine[];
  leftOut: ReadonlySet<string>;
  before: LinesBefore;
  who: string | null;
  /** For a line nothing says the source of: all that may have written it. */
  unknown?: readonly string[];
}): MemoryLine[] {
  const { next, current, leftOut, before, who, unknown } = input;
  const own = who === null ? [] : [who];
  const shown = current.filter((line) => !isHidden(line, leftOut));
  const fresh = next.flatMap((line, at) =>
    typeof line === "string" ? [{ text: line, at }] : [],
  );
  const stood = new Map(
    alignLines(
      shown.map(({ text }) => text),
      fresh.map(({ text }) => text),
    ).map(([from, to]) => [
      (fresh[to] as { at: number }).at,
      shown[from] as MemoryLine,
    ]),
  );
  const hiddenWords = new Set(
    current.flatMap((line) =>
      isHidden(line, leftOut) ? [line.text.trim()] : [],
    ),
  );
  const moved = new Map<string, readonly string[]>();
  for (const { text, of } of shown) {
    const says = memoryLineText(text);
    if (says !== null) moved.set(says, union([moved.get(says) ?? [], of]));
  }
  const alike = alikeLines();
  // The front matter's own lines stand as long as something is between them.
  const end = headEnd(
    next.map((line) => (typeof line === "string" ? { text: line } : line)),
  );
  return next.map((line, at): MemoryLine => {
    if (typeof line !== "string") return line;
    if (line.trim() === "" || (end > 0 && (at === 0 || at === end))) {
      return { text: line, of: [] };
    }
    const there = stood.get(at);
    if (there !== undefined) return there;
    const says = memoryLineText(line);
    if (says === null) return { text: line, of: own };
    const known = moved.get(says) ?? before.known.get(says);
    const of =
      known ??
      unknown ??
      union([
        own,
        ...before.gone.flatMap((one) =>
          alike(says, one.text) ? [one.of] : [],
        ),
      ]);
    return hiddenWords.has(line.trim())
      ? { text: line, of, again: true }
      : { text: line, of };
  });
}

/** `LinesBefore.known` of these files, each without what its copy left out. */
export function knownMemoryLines(
  files: Iterable<{
    lines: readonly MemoryLine[];
    leftOut?: ReadonlySet<string>;
  }>,
): Map<string, readonly string[]> {
  const known = new Map<string, readonly string[]>();
  for (const { lines, leftOut = NONE } of files) {
    for (const line of lines) {
      const says = memoryLineText(line.text);
      if (says === null || isHidden(line, leftOut)) continue;
      known.set(says, union([known.get(says) ?? [], line.of]));
    }
  }
  return known;
}

/** The lines of `lines` that say something `kept` does not say any more. */
export const goneMemoryLines = (
  lines: readonly MemoryLine[],
  kept: ReadonlySet<string>,
  leftOut: ReadonlySet<string> = NONE,
): { text: string; of: readonly string[] }[] =>
  lines.flatMap((line) => {
    const says = memoryLineText(line.text);
    return says === null || kept.has(says) || isHidden(line, leftOut)
      ? []
      : [{ text: says, of: line.of }];
  });
