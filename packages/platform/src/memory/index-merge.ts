const linesOf = (text: string): string[] =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n");

/**
 * The index file after one session's change, when another session changed
 * it since this one's copy was mounted: the lines this session took out of
 * its base go, the lines it added are appended, and every other line of the
 * current file stays where it is.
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

/** The non-blank lines of `next` that `previous` does not have, once each. */
export function newIndexLines(previous: string, next: string): string[] {
  const before = new Set(linesOf(previous));
  return [
    ...new Set(
      linesOf(next).filter((line) => line.trim() !== "" && !before.has(line)),
    ),
  ];
}
