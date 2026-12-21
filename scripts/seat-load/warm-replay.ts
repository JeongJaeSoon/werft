/**
 * Replays a seat-load run's worker launches against a pool of warm workers
 * that no run has: what a pool of each size would have hit, and what it
 * would have held idle. A warm worker removes a launch's "launch → claim"
 * (worker_launches.slot_reserved_at → its first attempt's start); the rest
 * of a re-attach (restore, engine start) is the same either way.
 *
 *   bun scripts/seat-load/warm-replay.ts --run <result.json>
 *     [--refill <result.json>] [--sizes 0,2,5,10,20] [--assign 0.1,0.3,0.5]
 *     [--seed 1]
 *
 * --run is the run whose arrivals are replayed (main.ts's --out file).
 * --refill is a run whose launch → claim times stand for refilling one warm
 * worker after it was taken (default: --run's own). --assign is the seconds
 * a hit takes to hand the warm worker its session.
 *
 * The replay is open-loop: a hit does not move later arrivals. A launch
 * that finds no warm worker ready takes the cold time it measured, as a miss
 * goes the new-Pod way; one still refilling is not waited for. Launches
 * never claimed are counted and left out.
 */
import { readFile } from "node:fs/promises";
import { type LaunchRow, pct } from "./report.ts";
import { rngOf } from "./scenario.ts";

export async function launchesOf(path: string): Promise<LaunchRow[]> {
  const result = JSON.parse(await readFile(path, "utf8")) as {
    run?: { rows?: { launches?: unknown } };
  };
  const launches = result.run?.rows?.launches;
  const time = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (
    !Array.isArray(launches) ||
    !launches.every(
      (l: LaunchRow) =>
        time(l?.reserved) && (l.claimed === null || time(l.claimed)),
    )
  )
    throw new Error(
      `${path}: not a seat-load result: run.rows.launches[] needs numeric reserved and a numeric or null claimed`,
    );
  return launches;
}

export const coldTimes = (launches: LaunchRow[]) =>
  launches.flatMap((l) => (l.claimed === null ? [] : [l.claimed - l.reserved]));

export type Replay = {
  size: number;
  assign: number;
  launches: number;
  unclaimed: number;
  hits: number;
  attach_p50: number | null;
  attach_p95: number | null;
  /** Seconds warm workers sat ready with no session, summed over the pool. */
  idle_slot_sec: number;
  /** idle_slot_sec over the replayed span: warm workers ready on average. */
  idle_mean: number;
};

export function replay(
  launches: LaunchRow[],
  refill: number[],
  size: number,
  assign: number,
  seed = 1,
): Replay {
  if (size > 0 && refill.length === 0)
    throw new Error("no claimed launch to take refill times from");
  const claimed = launches
    .filter((l): l is LaunchRow & { claimed: number } => l.claimed !== null)
    .sort((a, b) => a.reserved - b.reserved);
  const start = Math.min(0, ...claimed.map((l) => l.reserved));
  const end = claimed.at(-1)?.reserved ?? start;
  const random = rngOf(seed);
  // When each warm worker is ready next; all are ready at the start.
  const ready = Array.from({ length: size }, () => start);
  const attach: number[] = [];
  let hits = 0;
  let idle = 0;
  for (const l of claimed) {
    // Ready workers are alike: which one is taken changes no total.
    const pick = ready.findIndex((at) => at <= l.reserved);
    if (pick < 0) {
      attach.push(l.claimed - l.reserved);
      continue;
    }
    hits += 1;
    attach.push(assign);
    idle += l.reserved - (ready[pick] as number);
    ready[pick] =
      l.reserved + (refill[Math.floor(random() * refill.length)] as number);
  }
  for (const at of ready) idle += Math.max(0, end - at);
  const round = (v: number | null) =>
    v === null ? null : Number(v.toFixed(2));
  return {
    size,
    assign,
    launches: claimed.length,
    unclaimed: launches.length - claimed.length,
    hits,
    attach_p50: round(pct(attach, 0.5)),
    attach_p95: round(pct(attach, 0.95)),
    idle_slot_sec: Number(idle.toFixed(1)),
    idle_mean: end > start ? Number((idle / (end - start)).toFixed(2)) : 0,
  };
}

export function table(rows: Replay[]): string {
  const cell = (v: number | null) => (v === null ? "-" : String(v));
  return [
    "| size | assign s | hits / launches | hit % | launch→claim p50 / p95 s | idle warm slot·s | idle warm mean | unclaimed |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.size} | ${r.size === 0 ? "-" : r.assign} | ${r.hits} / ${r.launches} | ${
          r.launches === 0 ? "-" : ((100 * r.hits) / r.launches).toFixed(1)
        } | ${cell(r.attach_p50)} / ${cell(r.attach_p95)} | ${r.idle_slot_sec} | ${r.idle_mean} | ${r.unclaimed} |`,
    ),
  ].join("\n");
}

function numbers(flag: string, text: string, whole: boolean): number[] {
  // Number("") is 0: an empty item is not a number here.
  const list = text
    .split(",")
    .map((n) => (n.trim() === "" ? Number.NaN : Number(n)));
  if (
    !list.every(
      (n) => Number.isFinite(n) && n >= 0 && (!whole || Number.isInteger(n)),
    )
  )
    throw new Error(
      `${flag} takes ${whole ? "whole " : ""}numbers from 0, comma-separated, not '${text}'`,
    );
  return list;
}

if (import.meta.main) {
  const args = new Map<string, string>();
  for (let i = 2; i < Bun.argv.length; i += 2)
    args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
  const known = ["--run", "--refill", "--sizes", "--assign", "--seed"];
  const unknown = [...args.keys()].filter((k) => !known.includes(k));
  const runPath = args.get("--run");
  // A flag given last has no value: not the same as leaving it out.
  if (!runPath || unknown.length > 0 || [...args.values()].includes("")) {
    console.error(
      "usage: warm-replay.ts --run <result.json> [--refill <result.json>] [--sizes 0,2,5,10,20] [--assign 0.1,0.3,0.5] [--seed 1]",
    );
    process.exit(2);
  }
  const launches = await launchesOf(runPath);
  const refillPath = args.get("--refill");
  const refill = coldTimes(
    refillPath ? await launchesOf(refillPath) : launches,
  );
  const sizes = numbers("--sizes", args.get("--sizes") ?? "0,2,5,10,20", true);
  const assigns = numbers(
    "--assign",
    args.get("--assign") ?? "0.1,0.3,0.5",
    false,
  );
  const [seed] = numbers("--seed", args.get("--seed") ?? "1", true);
  const rows = sizes.flatMap((size) =>
    (size === 0 ? [0] : assigns).map((assign) =>
      replay(launches, refill, size, assign, seed),
    ),
  );
  console.log(table(rows));
}
