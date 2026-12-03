const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");

/**
 * A memory file after one session's change, when another session changed it
 * since this one's copy was mounted: the lines this session took out of its
 * base go, the lines it added are appended, and every other line of the
 * current file stays where it is. Lines are a set: a line the file already
 * has, a blank one included, is not added again, and an added line lands at
 * the end, not where its session put it.
 */
export function mergeIndexLines(input: {
  current: string;
  base: string;
  mine: string;
}): string {
  const base = new Set(linesOf(input.base));
  const mine = linesOf(input.mine);
  const kept = new Set(mine);
  const removed = new Set([...base].filter((line) => !kept.has(line)));
  const merged = linesOf(input.current).filter((line) => !removed.has(line));
  const present = new Set(merged);
  for (const line of mine) {
    if (!base.has(line) && !present.has(line)) {
      merged.push(line);
      present.add(line);
    }
  }
  return merged.length === 0 ? "" : `${merged.join("\n")}\n`;
}

// Past this many cells two files are not aligned line by line: the table
// would be larger than a harvest should hold.
const ALIGN_MAX_CELLS = 4_000_000;

/**
 * Where `to` differs from `from`: each run of lines taken out, with the
 * lines put in their place. Aligned on the longest run of lines the two
 * share; files too large to align are one run.
 */
function changedRuns(
  from: readonly string[],
  to: readonly string[],
): { removed: string[]; added: string[] }[] {
  let start = 0;
  while (
    start < from.length &&
    start < to.length &&
    from[start] === to[start]
  ) {
    start += 1;
  }
  let fromEnd = from.length;
  let toEnd = to.length;
  while (
    fromEnd > start &&
    toEnd > start &&
    from[fromEnd - 1] === to[toEnd - 1]
  ) {
    fromEnd -= 1;
    toEnd -= 1;
  }
  const a = from.slice(start, fromEnd);
  const b = to.slice(start, toEnd);
  if (a.length === 0 && b.length === 0) return [];
  if (a.length * b.length > ALIGN_MAX_CELLS) return [{ removed: a, added: b }];
  // shared[i][j]: how many lines a[i..] and b[j..] share, in order.
  const width = b.length + 1;
  const shared = new Uint16Array((a.length + 1) * width);
  const at = (i: number, j: number) => shared[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      shared[i * width + j] =
        a[i] === b[j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const runs: { removed: string[]; added: string[] }[] = [];
  let run: { removed: string[]; added: string[] } = { removed: [], added: [] };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const taken = a[i];
    const put = b[j];
    if (taken !== undefined && taken === put) {
      if (run.removed.length + run.added.length > 0) runs.push(run);
      run = { removed: [], added: [] };
      i += 1;
      j += 1;
    } else if (
      put !== undefined &&
      (taken === undefined || at(i, j + 1) >= at(i + 1, j))
    ) {
      run.added.push(put);
      j += 1;
    } else if (taken !== undefined) {
      run.removed.push(taken);
      i += 1;
    }
  }
  if (run.removed.length + run.added.length > 0) runs.push(run);
  return runs;
}

/**
 * The lines of `mine` that changed a line another session changed too:
 * where this session put lines in the place of lines of its base, and the
 * current file no longer has one of those base lines either. The merge keeps
 * both sessions' lines, so nothing is lost; these are the ones left for the
 * agent to settle. A line only added, only taken out, changed by one session
 * alone, or changed the same way by both is none of them. Of a run of
 * neighbouring lines rewritten one for one, each is judged by the line at
 * its place.
 */
export function unmergedLines(input: {
  current: string;
  base: string;
  mine: string;
}): string[] {
  const current = new Set(linesOf(input.current));
  const unmerged: string[] = [];
  for (const run of changedRuns(linesOf(input.base), linesOf(input.mine))) {
    // As many lines put in as taken out: each stands for the one at its place.
    const paired = run.removed.length === run.added.length;
    run.added.forEach((line, at) => {
      const replaced = (
        paired ? run.removed.slice(at, at + 1) : run.removed
      ).filter((taken) => taken.trim() !== "");
      if (
        replaced.some((taken) => !current.has(taken)) &&
        line.trim() !== "" &&
        !current.has(line) &&
        !unmerged.includes(line)
      ) {
        unmerged.push(line);
      }
    });
  }
  return unmerged;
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
