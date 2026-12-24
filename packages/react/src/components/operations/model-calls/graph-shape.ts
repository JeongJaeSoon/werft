export type Point = readonly [x: number, y: number];

const NICE = [1, 2, 2.5, 5, 10];

/** The top of a scale of four even steps; whole numbers only for a count. */
export function scaleTop(highest: number, whole: boolean): number {
  const step = Math.max(highest, whole ? 4 : 0.4) / 4;
  const power = 10 ** Math.floor(Math.log10(step));
  const nice = NICE.map((times) => times * power).find(
    // A hair under, for what floating point adds to an exact step.
    (value) => value >= step * 0.9999 && (!whole || Number.isInteger(value)),
  );
  return 4 * (nice ?? step);
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * A smooth path through every point that never leaves the range of the two
 * points it joins (Fritsch and Carlson's monotone cubic): a curve must not
 * show a figure nobody measured.
 */
export function smoothPath(points: readonly Point[]): string {
  const [first, ...rest] = points;
  if (first === undefined) return "";
  const slopes = rest.map((point, index) => {
    const [x, y] = points[index] ?? first;
    return (point[1] - y) / (point[0] - x);
  });
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined || after === undefined)
      return before ?? after ?? 0;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  const curves = rest.map((point, index) => {
    const from = points[index] ?? first;
    const third = (point[0] - from[0]) / 3;
    return `C${[
      from[0] + third,
      from[1] + (tangents[index] ?? 0) * third,
      point[0] - third,
      point[1] - (tangents[index + 1] ?? 0) * third,
      point[0],
      point[1],
    ]
      .map(round)
      .join(",")}`;
  });
  return `M${round(first[0])},${round(first[1])}${curves.join("")}`;
}

/** The runs of indexes that have a value: a line breaks where one has none. */
export function measuredRuns(
  values: readonly (number | null)[],
): { index: number; value: number }[][] {
  const runs: { index: number; value: number }[][] = [];
  let open = false;
  for (const [index, value] of values.entries()) {
    if (value === null) {
      open = false;
      continue;
    }
    if (!open) runs.push([]);
    open = true;
    runs.at(-1)?.push({ index, value });
  }
  return runs;
}

export type BarPart = { readonly value: number; readonly color: string };

/** Under this many pixels, pieces of a bar are not told apart. */
const THIN_PX = 5;

/**
 * Failures too thin to tell apart are one piece in the colour of the
 * commonest, so that a few in thousands do not look like many.
 */
export function mergeThin(
  failures: readonly BarPart[],
  pxPerCall: number,
): BarPart[] {
  const shown = failures.filter(({ value }) => value > 0);
  const total = shown.reduce((sum, { value }) => sum + value, 0);
  if (shown.length < 2 || total * pxPerCall >= THIN_PX) return shown;
  const most = shown.reduce((a, b) => (b.value > a.value ? b : a));
  return [{ value: total, color: most.color }];
}

/**
 * Where names stand over their own times on one line, the first ones first:
 * null for one that would lie over another.
 */
export function placeMarks(
  marks: readonly { from: number; to: number; width: number }[],
  right: number,
): (number | null)[] {
  const taken: [number, number][] = [];
  return marks.map(({ from, to, width }) => {
    const left = Math.max(
      0,
      from + width > right ? Math.min(to, right) - width : from,
    );
    if (taken.some(([a, b]) => left < b + 4 && left + width > a - 4)) {
      return null;
    }
    taken.push([left, left + width]);
    return left;
  });
}
