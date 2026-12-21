import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LaunchRow } from "../scripts/seat-load/report.ts";
import {
  coldTimes,
  launchesOf,
  replay,
  table,
} from "../scripts/seat-load/warm-replay.ts";

const script = join(import.meta.dir, "..", "scripts/seat-load/warm-replay.ts");
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "warm-replay-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const launch = (reserved: number, claimed: number | null): LaunchRow => ({
  session_id: crypto.randomUUID(),
  reserved,
  claimed,
  released: null,
  drain_requested: null,
});
// Cold launch → claim 4, 5, 1 and 2 s; one launch never claimed.
const launches = [
  launch(11, 16),
  launch(10, 14),
  launch(12, 13),
  launch(30, 32),
  launch(40, null),
];

const resultFile = (name: string, rows: LaunchRow[]) => {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ run: { rows: { launches: rows } } }));
  return path;
};

describe("replay", () => {
  test("no pool: every launch keeps its cold time", () => {
    expect(replay(launches, [10], 0, 0.3)).toEqual({
      size: 0,
      assign: 0.3,
      launches: 4,
      unclaimed: 1,
      hits: 0,
      attach_p50: 2,
      attach_p95: 5,
      idle_slot_sec: 0,
      idle_mean: 0,
    });
  });

  test("one warm worker: taken at 10, refilling until 20, so 11 and 12 miss and 30 hits", () => {
    expect(replay(launches, [10], 1, 0.3)).toMatchObject({
      hits: 2,
      attach_p50: 0.3,
      attach_p95: 5,
      // Idle 0 → 10 and 20 → 30; refilling again past the last arrival.
      idle_slot_sec: 20,
      idle_mean: 0.67,
    });
  });

  test("two warm workers: 12 misses, the rest hit, idle counted to the last arrival", () => {
    expect(replay(launches, [10], 2, 0.5)).toMatchObject({
      hits: 3,
      attach_p50: 0.5,
      attach_p95: 1,
      // 0 → 10, 0 → 11, 20 → 30, and 21 → 30.
      idle_slot_sec: 40,
      idle_mean: 1.33,
    });
  });

  test("a pool larger than the arrivals hits all and idles the rest", () => {
    expect(replay(launches, [10], 10, 0.1)).toMatchObject({
      hits: 4,
      attach_p95: 0.1,
    });
  });

  test("the same seed draws the same refill times", () => {
    const refill = [1, 3, 8, 20, 25, 40];
    const many = Array.from({ length: 200 }, (_, i) =>
      launch(i * 2, i * 2 + 6),
    );
    const a = replay(many, refill, 3, 0.3, 7);
    expect(replay(many, refill, 3, 0.3, 7)).toEqual(a);
    expect(a.hits).toBeGreaterThan(0);
    expect(a.hits).toBeLessThan(200);
  });

  test("a pool with no refill times is refused", () => {
    expect(() => replay(launches, [], 1, 0.3)).toThrow("no claimed launch");
  });

  test("no pool needs no refill times", () => {
    expect(replay(launches, [], 0, 0.3).launches).toBe(4);
  });

  test("a span of no length has no idle mean to divide", () => {
    expect(replay([launch(0, 1)], [1], 1, 0.3).idle_mean).toBe(0);
  });

  test("a run with no launch shows dashes where there is no value", () => {
    expect(table([replay([], [], 0, 0.3)]).split("\n")[2]).toBe(
      "| 0 | - | 0 / 0 | - | - / - | 0 | 0 | 0 |",
    );
  });
});

describe("seat-load result files", () => {
  test("cold times come from claimed launches", async () => {
    const rows = await launchesOf(resultFile("run.json", launches));
    expect(coldTimes(rows).sort()).toEqual([1, 2, 4, 5]);
  });

  for (const [name, body] of [
    ["no run.rows.launches", { run: { rows: {} } }],
    [
      "a launch with a text time",
      { run: { rows: { launches: [{ reserved: "1", claimed: 2 }] } } },
    ],
    [
      "a launch with a text claim time",
      { run: { rows: { launches: [{ reserved: 1, claimed: "2" }] } } },
    ],
  ] as const)
    test(`${name} is refused`, async () => {
      const path = join(dir, "bad.json");
      writeFileSync(path, JSON.stringify(body));
      await expect(launchesOf(path)).rejects.toThrow("not a seat-load result");
    });

  test("main.ts still writes run.rows.launches with reserved and claimed", () => {
    // The shape warm-replay reads; main.ts has no exported result type.
    const main = readFileSync(
      join(import.meta.dir, "..", "scripts/seat-load/main.ts"),
      "utf8",
    );
    expect(main).toContain(
      "'launches', coalesce((select json_agg(json_build_object('session_id', w.session_id,",
    );
    expect(main).toMatch(/'reserved', \$\{epoch\("w\.slot_reserved_at"\)\}/);
    expect(main).toMatch(
      /'claimed', \(select \$\{epoch\("min\(a\.started_at\)"\)\}/,
    );
    expect(main).toMatch(/\n {2}run: \{\n[\s\S]*?\n {4}rows,\n {2}\},\n/);
  });
});

describe("cli", () => {
  const cli = (...args: string[]) => {
    const r = Bun.spawnSync([process.execPath, script, ...args]);
    return {
      code: r.exitCode,
      out: r.stdout.toString(),
      err: r.stderr.toString(),
    };
  };

  test("prints one row for size 0 and one per assign for each other size, refilling from --refill", () => {
    const run = resultFile("run.json", launches);
    // Refilling takes 100 s: after the hit at 10 nothing else hits.
    const refill = resultFile("refill.json", [launch(0, 100)]);
    const r = cli(
      "--run",
      run,
      "--refill",
      refill,
      "--sizes",
      "0,1",
      "--assign",
      "0.2,0.4",
    );
    expect(r.code).toBe(0);
    expect(r.out.trimEnd().split("\n").slice(2)).toEqual([
      "| 0 | - | 0 / 4 | 0.0 | 2 / 5 | 0 | 0 | 1 |",
      "| 1 | 0.2 | 1 / 4 | 25.0 | 1 / 5 | 10 | 0.33 | 1 |",
      "| 1 | 0.4 | 1 / 4 | 25.0 | 1 / 5 | 10 | 0.33 | 1 |",
    ]);
  });

  test("left out, --sizes, --assign and --seed take the documented ones", () => {
    // Cold times that differ, so which refill a seed draws shows.
    const run = resultFile(
      "run.json",
      Array.from({ length: 60 }, (_, i) => launch(i, i + 1 + ((i * 7) % 23))),
    );
    const left = cli("--run", run);
    expect(left.code).toBe(0);
    expect(left.out).toBe(
      cli(
        "--run",
        run,
        "--sizes",
        "0,2,5,10,20",
        "--assign",
        "0.1,0.3,0.5",
        "--seed",
        "1",
      ).out,
    );
  });

  test.each([
    ["--sizes", "1,"],
    ["--sizes", "-1"],
    ["--sizes", "1, "],
    ["--assign", "Infinity"],
  ])("%s '%s' is not a list of numbers", (flag, value) => {
    const bad = cli("--run", resultFile("run.json", launches), flag, value);
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain("numbers from 0");
  });

  test("no --run, or a flag with no value, stops with usage", () => {
    const run = resultFile("run.json", launches);
    for (const args of [[], ["--run", run, "--refill"]]) {
      const bad = cli(...args);
      expect(bad.code).toBe(2);
      expect(bad.err).toContain("usage:");
    }
  });

  test("an unknown flag or a bad list stops with usage", () => {
    const run = resultFile("run.json", launches);
    expect(cli("--run", run, "--size", "2").code).toBe(2);
    const bad = cli("--run", run, "--sizes", "2.5");
    expect(bad.code).not.toBe(0);
    expect(bad.err).toContain("--sizes takes whole numbers");
  });
});
