import { WIRES } from "./map";
import type { PartId } from "./parts";

/** A box as laid out, in the phone map's own pixels. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Point = [x: number, y: number];

/** The wires with the fewest ways round go first. */
const ORDER = [
  8, 11, 12, 5, 6, 0, 1, 2, 3, 4, 7, 18, 19, 9, 10, 17, 16, 13, 14, 15, 20, 21,
  22,
];

const middle = (a: number, b: number) => (a + b) / 2;

/**
 * Lines between boxes that the page has already laid out. A wire that would
 * cross another box or run along another wire is left out: the words under the
 * map name it.
 */
export function phoneRoutes({
  parts,
  titles,
  width,
  wires,
  main,
}: {
  parts: Map<PartId, Rect>;
  /** The zones' names, which no line may cross. */
  titles: Rect[];
  width: number;
  wires: number[];
  /** The view whose main wires these are, when no step is picked. */
  main?: string;
}): [index: number, path: string][] {
  const drawn: Point[][] = [];
  const routes: [number, string][] = [];

  function clear(points: Point[], ends: (Rect | undefined)[]) {
    const others = [...parts.values(), ...titles].filter(
      (rect) => !ends.includes(rect),
    );
    return segments(points).every(([[x1, y1], [x2, y2]]) =>
      others.every(
        (r) =>
          Math.max(x1, x2) < r.left - 2 ||
          Math.min(x1, x2) > r.right + 2 ||
          Math.max(y1, y2) < r.top - 2 ||
          Math.min(y1, y2) > r.bottom + 2,
      ),
    );
  }

  function route(index: number): Point[] | undefined {
    const wire = WIRES[index];
    const s = wire && parts.get(wire.from);
    const t = wire && parts.get(wire.to);
    if (!s || !t) return undefined;
    const free = (points: Point[]) => clear(points, [s, t]);

    const sharedY = Math.min(s.bottom, t.bottom) - Math.max(s.top, t.top);
    if (sharedY > 18 && (s.right < t.left || t.right < s.left)) {
      const y = Math.max(s.top, t.top) + sharedY / 2;
      const right = s.left < t.left;
      const line: Point[] = [
        [right ? s.right + 3 : s.left - 3, y],
        [right ? t.left - 4 : t.right + 4, y],
      ];
      return free(line) ? line : undefined;
    }

    const down = s.top < t.top;
    const start = down ? s.bottom + 3 : s.top - 3;
    const end = down ? t.top - 4 : t.bottom + 4;
    if (Math.abs(end - start) < 12) return undefined;

    // Four wires join the two stores and the control plane; each has its lane.
    if (main === "storage") {
      const lane = {
        4: s.right - 28,
        19: middle(s.left, s.right) + 10,
        18: t.right - 11,
      }[index];
      if (lane)
        return [
          [lane, start],
          [lane, end],
        ];
      if (index === 3) {
        const y = middle(start, end);
        return [
          [s.left + 18, start],
          [s.left + 18, y],
          [t.right - 15, y],
          [t.right - 15, end],
        ];
      }
    }

    // Scheduler to worker and worker to proxy run side by side in the gutter.
    if (index === 8 || index === 12) {
      const made = index === 8;
      const [above, worker] = made ? [s, t] : [t, s];
      const rail = width / 2 + (main === "install" ? 5 : 0) + (made ? -7 : 7);
      const inset = (above.right - above.left) * 0.35;
      const x = made ? above.left + inset : above.right - inset;
      const y = above.bottom + 20;
      const bend = worker.top - (made ? 27 : 15);
      const wx = made
        ? middle(worker.left, worker.right) - 16
        : worker.right - 18;
      const line: Point[] = [
        [x, above.bottom + 4],
        [x, y],
        [rail, y],
        [rail, bend],
        [wx, bend],
        [wx, worker.top - 4],
      ];
      if (free(line)) return made ? line : line.reverse();
    }

    const left = Math.max(s.left, t.left) + 10;
    const right = Math.min(s.right, t.right) - 10;
    if (right - left > -2) {
      const quarter = (right - left) / 4;
      for (const x of [
        middle(left, right),
        left + quarter,
        right - quarter,
        right,
        left,
      ]) {
        const line: Point[] = [
          [x, start],
          [x, end],
        ];
        if (free(line)) return line;
      }
    }

    const step = down ? 10 : -10;
    for (const y of [middle(start, end), start + step, end - step]) {
      const line: Point[] = [
        [middle(s.left, s.right), start],
        [middle(s.left, s.right), y],
        [middle(t.left, t.right), y],
        [middle(t.left, t.right), end],
      ];
      if (free(line)) return line;
    }
    return undefined;
  }

  for (const index of ORDER) {
    const points = wires.includes(index) ? route(index) : undefined;
    if (!points || drawn.some((line) => runsAlong(line, points))) continue;
    drawn.push(points);
    routes.push([index, rounded(points)]);
  }
  return routes;
}

function segments(points: Point[]): [Point, Point][] {
  return points.slice(1).map((point, index) => [points[index] as Point, point]);
}

function runsAlong(a: Point[], b: Point[]) {
  const shared = (p: number, q: number, u: number, v: number) =>
    Math.min(Math.max(p, q), Math.max(u, v)) -
      Math.max(Math.min(p, q), Math.min(u, v)) >
    5;
  return segments(a).some(([[x1, y1], [x2, y2]]) =>
    segments(b).some(
      ([[u1, v1], [u2, v2]]) =>
        (x1 === x2 &&
          u1 === u2 &&
          Math.abs(x1 - u1) < 5 &&
          shared(y1, y2, v1, v2)) ||
        (y1 === y2 &&
          v1 === v2 &&
          Math.abs(y1 - v1) < 5 &&
          shared(x1, x2, u1, u2)),
    ),
  );
}

/** A path with its corners rounded. */
function rounded(points: Point[]) {
  return points
    .map(([x, y], index) => {
      const before = points[index - 1];
      const after = points[index + 1];
      if (!before) return `M${x} ${y}`;
      if (!after) return `L${x} ${y}`;
      const [ax, ay] = before;
      const [bx, by] = after;
      const r = Math.min(
        7,
        Math.hypot(x - ax, y - ay) / 2,
        Math.hypot(bx - x, by - y) / 2,
      );
      return `L${x - Math.sign(x - ax) * r} ${y - Math.sign(y - ay) * r}Q${x} ${y} ${x + Math.sign(bx - x) * r} ${y + Math.sign(by - y) * r}`;
    })
    .join("");
}
