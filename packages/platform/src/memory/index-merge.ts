const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");
const fileOf = (lines: readonly string[]): string =>
  lines.length === 0 ? "" : `${lines.join("\n")}\n`;

// The steps one merge may spend lining lines up: a count, not a time, so one
// input is merged alike wherever it runs. They grow with how much was changed,
// not with how long the file is: enough for two sessions that each rewrote
// every line of an 800-line file, and some 15 ms of the control host's one
// thread at the most.
const ALIGN_MAX_STEPS = 2_000_000;

type Budget = { steps: number };

/**
 * The longest run of lines `a` and `b` share, in order, as the places of
 * each shared line in the two; null when finding it takes more steps than
 * `budget` has left. Lines are told apart by where they stand, so of two
 * lines with one text each is its own. Of the longest runs it is the one
 * that, read from the start, pairs two lines as soon as they are alike and
 * otherwise passes a line of `b` first whenever that shortens no run.
 */
function sharedLines(
  a: readonly number[],
  b: readonly number[],
  budget: Budget,
): [number, number][] | null {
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
  if (rows > 0 && columns > 0) {
    // Read from the end, diagonal k holds the places where k more lines of
    // `a` than of `b` are passed. reach[e] is, for every second diagonal
    // from low(e), the most lines of `a` passed there with e lines left
    // unpaired, or -1: every place before it on its diagonal needs no more.
    const low = (e: number) =>
      e <= columns ? -e : -columns + ((e - columns) & 1);
    const high = (e: number) => (e <= rows ? e : rows - ((e - rows) & 1));
    const reach: Int32Array[] = [];
    let unpaired = -1;
    let before = new Int32Array(0);
    let beforeFrom = 0;
    let beforeTo = -1;
    let steps = 0;
    for (let e = 0; unpaired < 0; e++) {
      const from = low(e);
      const to = high(e);
      const row = new Int32Array(((to - from) >> 1) + 1);
      for (let k = from; k <= to; k += 2) {
        // By one more line of `a` from the diagonal below, or one more of
        // `b` from the one above.
        let x = e === 0 ? 0 : -1;
        if (k - 1 >= beforeFrom && k - 1 <= beforeTo) {
          const over = before[(k - 1 - beforeFrom) >> 1] as number;
          if (over >= 0 && over < rows) x = over + 1;
        }
        if (k + 1 >= beforeFrom && k + 1 <= beforeTo) {
          const over = before[(k + 1 - beforeFrom) >> 1] as number;
          if (over > x && over - k <= columns) x = over;
        }
        if (x >= 0) {
          const slid = x;
          while (
            x < rows &&
            x - k < columns &&
            a[aEnd - 1 - x] === b[bEnd - 1 - (x - k)]
          ) {
            x += 1;
          }
          steps += x - slid;
          if (x === rows && x - k === columns) {
            unpaired = e;
            break;
          }
        }
        row[(k - from) >> 1] = x;
      }
      steps += row.length;
      if (steps > budget.steps) return null;
      reach.push(row);
      before = row;
      beforeFrom = from;
      beforeTo = to;
    }
    budget.steps -= steps;
    const reached = (e: number, k: number): number =>
      k < low(e) || k > high(e)
        ? -1
        : ((reach[e] as Int32Array)[(k - low(e)) >> 1] as number);
    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      if (a[start + i] === b[start + j]) {
        pairs.push([start + i, start + j]);
        i += 1;
        j += 1;
        continue;
      }
      // Passing the line of `b` shortens no run when what is left after
      // it needs one line fewer unpaired.
      unpaired -= 1;
      const k = rows - i - (columns - j - 1);
      if (reached(unpaired, k) >= rows - i) j += 1;
      else i += 1;
    }
  }
  for (let at = 0; aEnd + at < a.length; at++) {
    pairs.push([aEnd + at, bEnd + at]);
  }
  return pairs;
}

/**
 * The places of the lines `a` and `b` share, in order. Of two that are too
 * far apart to be lined up, those they begin with alike.
 */
export function alignLines(
  a: readonly string[],
  b: readonly string[],
): [number, number][] {
  const ids = new Map<string, number>();
  const idsOf = (lines: readonly string[]) =>
    lines.map((line) => {
      const id = ids.get(line) ?? ids.size;
      ids.set(line, id);
      return id;
    });
  const from = idsOf(a);
  const to = idsOf(b);
  const found = sharedLines(from, to, { steps: ALIGN_MAX_STEPS });
  if (found !== null) return found;
  const pairs: [number, number][] = [];
  for (let at = 0; at < from.length && from[at] === to[at]; at++) {
    pairs.push([at, at]);
  }
  return pairs;
}

/** Lines `start` to `end` of the base, and what one side has in their place. */
type Change = { start: number; end: number; lines: number[] };

/**
 * What `to` changed of `base`, in the base's order. As many lines put in as
 * taken out are that many changes of one line, each standing for the line at
 * its place.
 */
function changesOf(
  base: readonly number[],
  to: readonly number[],
  budget: Budget,
): Change[] | null {
  const shared = sharedLines(base, to, budget);
  if (shared === null) return null;
  shared.push([base.length, to.length]);
  const changes: Change[] = [];
  let i = 0;
  let j = 0;
  for (const [kept, at] of shared) {
    if (kept - i === at - j) {
      for (let line = 0; line < kept - i; line++) {
        changes.push({
          start: i + line,
          end: i + line + 1,
          lines: [to[j + line] as number],
        });
      }
    } else changes.push({ start: i, end: kept, lines: to.slice(j, at) });
    i = kept + 1;
    j = at + 1;
  }
  return changes;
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
 * Whether `change` meets one of `others`, the other side's changes before
 * it in the base's order: one that ends before it starts cannot, nor any
 * before that one.
 */
function meetsOne(change: Change, others: readonly Change[]): boolean {
  for (let at = others.length - 1; at >= 0; at--) {
    const other = others[at] as Change;
    if (other.end < change.start) return false;
    if (meet(change, other)) return true;
  }
  return false;
}

/**
 * A memory file after one session's change, when another session changed it
 * since this one's copy was mounted: both sessions' changes to the base, each
 * where its session made it. Each session's changes are found by lining its
 * lines up with the base's: a line is told from another by its place, not
 * its text alone, so one of two lines that read alike can go, or be added,
 * and the other stays. A change the other session's do not meet is taken as
 * it is. Where they meet, nothing either wrote is dropped: the lines both
 * wrote alike stand once, the rest of the other session's before the rest of
 * this one's. The file ends with a newline.
 *
 * `unmerged` are the lines of `mine` left for the agent to settle, once
 * each: those it wrote where both sessions took out one line of the base
 * that was not blank, and that the other session did not write there too. A
 * line only added, only taken out, changed by one session alone, or changed
 * the same way by both is none of them. Of a run of neighbouring lines
 * rewritten one for one, each is judged by the line at its place.
 *
 * Null when the two changed too much to be lined up in the steps a merge
 * has: no file is made of them then, since one made without lining them up
 * would hold lines a session had taken out.
 */
export function mergeMemoryLines(input: {
  current: string;
  base: string;
  mine: string;
}): { body: string; unmerged: string[] } | null {
  const ids = new Map<string, number>();
  const texts: string[] = [];
  const blank: boolean[] = [];
  const idsOf = (text: string): number[] =>
    linesOf(text).map((line) => {
      let id = ids.get(line);
      if (id === undefined) {
        id = texts.length;
        ids.set(line, id);
        texts.push(line);
        blank.push(line.trim() === "");
      }
      return id;
    });
  const base = idsOf(input.base);
  const budget = { steps: ALIGN_MAX_STEPS };
  // The other session's, already in the file, then this one's.
  const theirs = changesOf(base, idsOf(input.current), budget);
  const ours = theirs && changesOf(base, idsOf(input.mine), budget);
  if (theirs === null || ours === null) return null;
  const sides = [theirs, ours] as const;
  const next = [0, 0];
  const lines: number[] = [];
  const unmerged = new Set<number>();
  const put = (from: readonly number[], start = 0, end = from.length) => {
    for (let at = start; at < end; at++) lines.push(from[at] as number);
  };
  let copied = 0;
  for (;;) {
    const their = sides[0][next[0] as number];
    const our = sides[1][next[1] as number];
    // The one that comes first in the base; lines put in before a line come
    // before what is put in that line's place.
    const first =
      our !== undefined &&
      (their === undefined ||
        our.start < their.start ||
        (our.start === their.start && our.end < their.end))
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
        if (change !== undefined && meetsOne(change, met[1 - side] ?? [])) {
          met[side].push(change);
          next[side] = (next[side] as number) + 1;
          grown = true;
        }
      }
    }
    // Each side's changes are in the base's order, and none reaches into the next.
    const start = Math.min(
      met[0][0]?.start ?? base.length,
      met[1][0]?.start ?? base.length,
    );
    const end = Math.max(met[0].at(-1)?.end ?? 0, met[1].at(-1)?.end ?? 0);
    put(base, copied, start);
    copied = Math.max(copied, end);
    const [others, mine] = met.map((changes) =>
      changes.flatMap((change) => change.lines),
    ) as [number[], number[]];
    if (met[0].length === 0 || met[1].length === 0) {
      put(others);
      put(mine);
      continue;
    }
    // Whether both took out one line of the base that was not blank.
    const taken = new Uint8Array(end - start);
    for (const change of met[0]) {
      taken.fill(1, change.start - start, change.end - start);
    }
    const sameLine = met[1].some((change) => {
      for (let at = change.start; at < change.end; at++) {
        if (taken[at - start] === 1 && !blank[base[at] as number]) return true;
      }
      return false;
    });
    const alike = sharedLines(others, mine, budget);
    if (alike === null) return null;
    alike.push([others.length, mine.length]);
    const theirTexts = new Set(others);
    let i = 0;
    let j = 0;
    for (const [both, at] of alike) {
      put(others, i, both);
      put(mine, j, at);
      if (both < others.length) lines.push(others[both] as number);
      for (let only = j; sameLine && only < at; only++) {
        const line = mine[only] as number;
        if (!blank[line] && !theirTexts.has(line)) unmerged.add(line);
      }
      i = both + 1;
      j = at + 1;
    }
  }
  put(base, copied);
  return {
    body: fileOf(lines.map((line) => texts[line] as string)),
    unmerged: [...unmerged].map((line) => texts[line] as string),
  };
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
