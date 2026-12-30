/** From this much in common on, a line is taken for a rewriting of the other. */
const ALIKE = 0.5;

// The steps one file's lines may be compared in, some 25 ms of the control
// host's one thread. Past them two lines count as alike, so a line may follow
// one session too many, never one too few.
const COMPARED_MAX = 5_000_000;
/** What looking at two lines costs before their characters are. */
const PAIR_STEPS = 50;

/** Whether the two have as many characters in common, in any order. */
function mayBeAlike(a: string, b: string): boolean {
  if ((2 * Math.min(a.length, b.length)) / (a.length + b.length) < ALIKE) {
    return false;
  }
  const left = new Map<string, number>();
  for (const one of a) left.set(one, (left.get(one) ?? 0) + 1);
  let common = 0;
  for (const one of b) {
    const count = left.get(one) ?? 0;
    if (count > 0) {
      left.set(one, count - 1);
      common += one.length;
    }
  }
  return (2 * common) / (a.length + b.length) >= ALIKE;
}

/**
 * The characters of the longest run `a` and `b` share, with those shared
 * before it and after it, found the same way.
 */
function sharedLength(
  a: string,
  b: string,
  spend: (steps: number) => boolean,
): number {
  if (a === "" || b === "") return 0;
  if (!spend(a.length * b.length)) return Number.POSITIVE_INFINITY;
  let best = 0;
  let aEnd = 0;
  let bEnd = 0;
  let above = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const row = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      const run = (above[j - 1] as number) + 1;
      row[j] = run;
      if (run > best) {
        best = run;
        aEnd = i;
        bEnd = j;
      }
    }
    above = row;
  }
  if (best === 0) return 0;
  return (
    best +
    sharedLength(a.slice(0, aEnd - best), b.slice(0, bEnd - best), spend) +
    sharedLength(a.slice(aEnd), b.slice(bEnd), spend)
  );
}

/** Tells whether two lines read alike, for the lines of one file. */
export function alikeLines(): (a: string, b: string) => boolean {
  let left = COMPARED_MAX;
  const spend = (steps: number) => {
    left -= steps;
    return left >= 0;
  };
  const words = new Map<string, ReadonlySet<string>>();
  const wordsOf = (text: string) => {
    const known = words.get(text) ?? new Set(text.split(/\s+/));
    words.set(text, known);
    return known;
  };
  return (a, b) => {
    if (!spend(PAIR_STEPS)) return true;
    const x = wordsOf(a);
    const y = wordsOf(b);
    let both = 0;
    for (const word of x) if (y.has(word)) both += 1;
    if (both / Math.min(x.size, y.size) >= ALIKE) return true;
    if (!mayBeAlike(a, b)) return false;
    return (2 * sharedLength(a, b, spend)) / (a.length + b.length) >= ALIKE;
  };
}
