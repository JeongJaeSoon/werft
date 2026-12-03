const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");
const fileOf = (lines: readonly string[]): string =>
  lines.length === 0 ? "" : `${lines.join("\n")}\n`;

// Past this many cells two runs of lines are not aligned line by line: the
// table would be larger than a harvest should hold.
const ALIGN_MAX_CELLS = 4_000_000;

/**
 * The longest run of lines `a` and `b` share, in order, as the places of
 * each shared line in the two. Lines are told apart by where they stand, so
 * of two lines with one text each is its own. Past what both start and end
 * with, runs too large to align share nothing.
 */
function sharedLines(
  a: readonly string[],
  b: readonly string[],
): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }
  const pairs: [number, number][] = [];
  for (let at = 0; at < start; at++) pairs.push([at, at]);
  const rows = aEnd - start;
  const columns = bEnd - start;
  if (rows * columns <= ALIGN_MAX_CELLS) {
    // shared[i][j]: how many lines the two share from there on, in order.
    const width = columns + 1;
    const shared = new Uint16Array((rows + 1) * width);
    const at = (i: number, j: number) => shared[i * width + j] ?? 0;
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = columns - 1; j >= 0; j--) {
        shared[i * width + j] =
          a[start + i] === b[start + j]
            ? at(i + 1, j + 1) + 1
            : Math.max(at(i + 1, j), at(i, j + 1));
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      if (a[start + i] === b[start + j]) {
        pairs.push([start + i, start + j]);
        i += 1;
        j += 1;
      } else if (at(i, j + 1) >= at(i + 1, j)) j += 1;
      else i += 1;
    }
  }
  for (let at = 0; aEnd + at < a.length; at++) {
    pairs.push([aEnd + at, bEnd + at]);
  }
  return pairs;
}

/** Lines `start` to `end` of the base, and what one side has in their place. */
type Change = { start: number; end: number; lines: string[] };

/**
 * What `to` changed of `base`, in the base's order. As many lines put in as
 * taken out are that many changes of one line, each standing for the line at
 * its place.
 */
function changesOf(base: readonly string[], to: readonly string[]): Change[] {
  const runs: Change[] = [];
  let i = 0;
  let j = 0;
  for (const [kept, at] of [
    ...sharedLines(base, to),
    [base.length, to.length] as const,
  ]) {
    if (kept > i || at > j) {
      runs.push({ start: i, end: kept, lines: to.slice(j, at) });
    }
    i = kept + 1;
    j = at + 1;
  }
  return runs.flatMap((run) =>
    run.end - run.start === run.lines.length
      ? run.lines.map((line, at) => ({
          start: run.start + at,
          end: run.start + at + 1,
          lines: [line],
        }))
      : [run],
  );
}

/**
 * Whether two sessions' changes meet: they took out one line of the base,
 * one put lines inside what the other took out, or both put lines at one
 * place. Changes that only touch, a line beside a line, do not.
 */
function meet(a: Change, b: Change): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  if (a.start === a.end) return b.start < a.start && a.start < b.end;
  if (b.start === b.end) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/**
 * One file out of two sessions' versions of one base. Each session's
 * changes are found by lining its lines up with the base's, and land where
 * that session made them: a change the other session's do not meet is
 * taken as it is. Where they meet, nothing either wrote is dropped: the
 * lines both wrote alike stand once, the rest of the other session's before
 * the rest of this one's. `unmerged` are this session's lines of those,
 * where both took out one line of the base that was not blank.
 */
function merged(input: { current: string; base: string; mine: string }): {
  lines: string[];
  unmerged: string[];
} {
  const base = linesOf(input.base);
  // The other session's, already in the file, then this one's.
  const sides = [
    changesOf(base, linesOf(input.current)),
    changesOf(base, linesOf(input.mine)),
  ] as const;
  const next = [0, 0];
  const lines: string[] = [];
  const unmerged: string[] = [];
  let copied = 0;
  for (;;) {
    const theirs = sides[0][next[0] as number];
    const ours = sides[1][next[1] as number];
    // The one that comes first in the base; lines put in before a line come
    // before what is put in that line's place.
    const first =
      ours !== undefined &&
      (theirs === undefined ||
        ours.start < theirs.start ||
        (ours.start === theirs.start && ours.end < theirs.end))
        ? 1
        : 0;
    const head = sides[first][next[first] as number];
    if (head === undefined) break;
    const met: [Change[], Change[]] = [[], []];
    met[first].push(head);
    next[first] = (next[first] as number) + 1;
    for (let grown = true; grown; ) {
      grown = false;
      for (const side of [0, 1] as const) {
        const change = sides[side][next[side] as number];
        if (
          change !== undefined &&
          met[1 - side]?.some((other) => meet(change, other))
        ) {
          met[side].push(change);
          next[side] = (next[side] as number) + 1;
          grown = true;
        }
      }
    }
    const all = [...met[0], ...met[1]];
    const start = Math.min(...all.map((change) => change.start));
    const end = Math.max(...all.map((change) => change.end));
    lines.push(...base.slice(copied, start));
    copied = Math.max(copied, end);
    const [others, mine] = met.map((changes) =>
      changes.flatMap((change) => change.lines),
    ) as [string[], string[]];
    if (met[0].length === 0 || met[1].length === 0) {
      lines.push(...others, ...mine);
      continue;
    }
    const within = (changes: readonly Change[], at: number) =>
      changes.some((change) => change.start <= at && at < change.end);
    const sameLine = base.some(
      (line, at) =>
        line.trim() !== "" && within(met[0], at) && within(met[1], at),
    );
    let i = 0;
    let j = 0;
    for (const [alike, at] of [
      ...sharedLines(others, mine),
      [others.length, mine.length] as const,
    ]) {
      const only = mine.slice(j, at);
      lines.push(...others.slice(i, alike), ...only);
      const both = others[alike];
      if (both !== undefined) lines.push(both);
      for (const line of sameLine ? only : []) {
        if (line.trim() !== "" && !unmerged.includes(line)) unmerged.push(line);
      }
      i = alike + 1;
      j = at + 1;
    }
  }
  lines.push(...base.slice(copied));
  return { lines, unmerged };
}

/**
 * A memory file after one session's change, when another session changed it
 * since this one's copy was mounted: both sessions' changes to the base, each
 * where its session made it. A line is told from another by its place, not
 * its text alone, so one of two lines that read alike can go, or be added,
 * and the other stays. The file ends with a newline.
 */
export function mergeIndexLines(input: {
  current: string;
  base: string;
  mine: string;
}): string {
  return fileOf(merged(input).lines);
}

/**
 * The lines of `mine` that changed a line another session changed too, and
 * not the same way: both sessions' lines are in the merged file, the other
 * session's first, so nothing is lost; these are the ones left for the agent
 * to settle, once each. A line only added, only taken out, changed by one
 * session alone, or changed the same way by both is none of them. Of a run
 * of neighbouring lines rewritten one for one, each is judged by the line at
 * its place.
 */
export function unmergedLines(input: {
  current: string;
  base: string;
  mine: string;
}): string[] {
  return merged(input).unmerged;
}

/** The non-blank lines of `next` that `previous` does not have, once each. */
export function newIndexLines(previous: string, next: string): string[] {
  const before = new Set(linesOf(previous));
  return [
    ...new Set(
      linesOf(next).filter((line) => line.trim() !== "" && !before.has(line)),
    ),
  ];
}
