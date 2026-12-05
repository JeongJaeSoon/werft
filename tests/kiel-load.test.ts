import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildRun,
  checksOf,
  type RunInput,
} from "../scripts/kiel-load/report.ts";
import {
  arrivalTimes,
  openingsOf,
  parseScenario,
  rngOf,
  scriptedTurn,
  turnSeconds,
} from "../scripts/kiel-load/scenario.ts";

const root = join(import.meta.dir, "..");
const sceneDir = join(root, "scripts/kiel-load/scenarios");
const scene = async (name: string) =>
  parseScenario(
    JSON.parse(await readFile(join(sceneDir, `${name}.json`), "utf8")),
  );

describe("kiel-load scenes", () => {
  test("every scene file parses and is named after its id", async () => {
    const files = (await readdir(sceneDir))
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files).toHaveLength(12);
    for (const file of files) {
      const parsed = parseScenario(
        JSON.parse(await readFile(join(sceneDir, file), "utf8")),
      );
      expect(`${parsed.id}.json`).toBe(file);
    }
  });

  test("a scene without slots, or a same_owner_as of another kind, is refused", () => {
    const base = {
      id: "x",
      description: "x",
      slots: 2,
      duration_sec: 10,
      seed: 1,
      owners: [{ id: "a", kind: "agent", turn: { p50_sec: 1, p90_sec: 2 } }],
    };
    expect(() => parseScenario({ ...base, slots: undefined })).toThrow(
      "scenario slots",
    );
    expect(() =>
      parseScenario({
        ...base,
        owners: [
          ...base.owners,
          {
            id: "b",
            kind: "person",
            same_owner_as: "a",
            turn: { p50_sec: 1, p90_sec: 2 },
          },
        ],
      }),
    ).toThrow("owners[1].same_owner_as");
  });

  test("d opens 10 agent sessions, 5 people at 60 s and one a minute from 120 s", async () => {
    const openings = openingsOf(await scene("d"), 3600);
    expect(openings).toHaveLength(70);
    expect(
      openings.filter((o) => o.ownerKind === "agent" && o.at === 0),
    ).toHaveLength(10);
    expect(
      openings
        .filter((o) => o.at === 60)
        .map((o) => o.owner)
        .sort(),
    ).toEqual(["p-0", "p-1", "p-2", "p-3", "p-4"]);
    expect(
      new Set(
        openings.filter((o) => o.owner.startsWith("q-")).map((o) => o.owner),
      ).size,
    ).toBe(55);
    expect(openings.at(-1)?.at).toBe(3360);
  });

  test("a shorter run opens only what arrives inside it", async () => {
    const s9 = await scene("s9-n30");
    expect(openingsOf(s9, 3600)).toHaveLength(630);
    expect(openingsOf(s9, 1200)).toHaveLength(230);
  });

  test("s13's batch and chat are one owner", async () => {
    const owners = new Set(
      openingsOf(await scene("s13-n10"), 1800).map((o) => o.owner),
    );
    expect([...owners].sort()).toEqual(["batch", "g-0", "g-1"]);
  });

  test("arrivals of each type", () => {
    const random = rngOf(3);
    expect(arrivalTimes({ type: "fixed", at: 5 }, 100, random)).toEqual([5]);
    expect(arrivalTimes({ type: "fixed", at: 5 }, 5, random)).toEqual([]);
    expect(
      arrivalTimes(
        { type: "burst", from: 10, to: 30, every_sec: 10, count: 2 },
        100,
        random,
      ),
    ).toEqual([10, 10, 20, 20, 30, 30]);
    const uniform = arrivalTimes(
      { type: "uniform", from: 0, to: 10, count: 4 },
      100,
      random,
    );
    expect(uniform).toHaveLength(4);
    expect(uniform.every((t) => t >= 0 && t <= 10)).toBe(true);
    const ramp = arrivalTimes(
      { type: "ramp", from: 0, to: 100, count: 400 },
      1000,
      random,
    );
    // Rising density: three times as many in the second half as in the first.
    const late = ramp.filter((t) => t >= 50).length;
    expect(late).toBeGreaterThan(270);
    expect(late).toBeLessThan(330);
    const poisson = arrivalTimes(
      { type: "poisson", from: 0, to: 100, rate_per_min: 60 },
      1000,
      random,
    );
    expect(poisson.length).toBeGreaterThan(70);
    expect(poisson.length).toBeLessThan(130);
  });

  test("turn lengths follow p50 and stop at max_sec", () => {
    const random = rngOf(9);
    expect(turnSeconds({ p50_sec: 8, p90_sec: 8 }, random)).toBe(8);
    for (let i = 0; i < 200; i += 1) {
      expect(
        turnSeconds({ p50_sec: 30, p90_sec: 140, max_sec: 60 }, random),
      ).toBeLessThanOrEqual(60);
    }
  });

  test("a scripted turn spreads its time over calls of at most 30 s", () => {
    const spec = (text: string) => JSON.parse(text.slice("GATE-SPEC ".length));
    const long = spec(scriptedTurn(75, false));
    expect(long.steps).toHaveLength(2);
    expect(long.steps.map((s: { delayMs: number }) => s.delayMs)).toEqual([
      25000, 25000,
    ]);
    expect(long.finalDelayMs).toBe(25000);
    const asking = spec(scriptedTurn(10, true));
    expect(asking.steps.map((s: { tool: string }) => s.tool)).toEqual([
      "AskUserQuestion",
    ]);
    expect(asking.finalDelayMs).toBe(10000);
    expect(asking.id).not.toBe(spec(scriptedTurn(10, true)).id);
  });
});

describe("kiel-load result", () => {
  // Two slots, 100 s. A and B are agents' loop sessions, P a person's.
  const input: RunInput = {
    slots: 2,
    sharePct: 10,
    until: 100,
    stepSec: 50,
    sessions: {
      A: { owner: "gA", ownerKind: "agent" },
      B: { owner: "gB", ownerKind: "agent" },
      P: { owner: "p0", ownerKind: "person" },
    },
    turns: [
      { session_id: "A", sequence: 1, created: 0, started: 3, ended: 40 },
      { session_id: "A", sequence: 2, created: 30, started: 40.1, ended: 90 },
      { session_id: "A", sequence: 3, created: 80, started: null, ended: null },
      { session_id: "B", sequence: 1, created: 0, started: 5, ended: 50 },
      { session_id: "B", sequence: 2, created: 70, started: null, ended: null },
      { session_id: "P", sequence: 1, created: 61, started: 64, ended: 70 },
    ],
    launches: [
      { session_id: "A", reserved: 0.5, released: null },
      { session_id: "B", reserved: 1, released: 60 },
      { session_id: "P", reserved: 62, released: null },
    ],
  };

  test("waits count only turns that had no slot; a turn behind an attached one is not waiting", () => {
    const run = buildRun(input);
    expect(run.waits).toEqual([
      { arrived: 0, wait: 3, kind: "loop" },
      { arrived: 0, wait: 5, kind: "loop" },
      { arrived: 61, wait: 3, kind: "person" },
    ]);
    expect(run.neverServed).toEqual([{ waited_at_least: 30, kind: "loop" }]);
  });

  test("samples in seat_timeline.py's shape", () => {
    const run = buildRun(input);
    expect(
      run.samples.map((s) => [
        s.t,
        s.used,
        s.free,
        s.waiting,
        s.people_running,
      ]),
    ).toEqual([
      [0, 0, 2, 2, 0],
      [50, 2, 0, 0, 0],
      [100, 2, 0, 1, 1],
    ]);
    expect(run.samples[1]?.agents_running).toEqual({ gA: 1, gB: 1 });
    expect(Object.keys(run.samples[0] ?? {})).toEqual([
      "t",
      "used",
      "releasing",
      "free",
      "waiting",
      "waiting_people",
      "waiting_agent_sessions",
      "people_running",
      "agents_running",
      "handbacks",
      "yields",
      "bounces",
      "cache_miss",
    ]);
  });

  test("summary in seat_sim.py's names", () => {
    const s = buildRun(input).summary as Record<string, unknown>;
    expect(s).toMatchObject({
      people_served: 1,
      people_never: 0,
      people_p50: 3,
      people_p95: 3,
      people_max: 3,
      agent_sessions_served: 2,
      agent_sessions_never: 1,
      agent_sessions_never_waited_at_least: 30,
      agent_sessions_p50: 3,
      agent_sessions_p95: 5,
      agent_sessions_max: 5,
      hand: 0,
      yield: 0,
      bounce: 0,
      idle_det: 1,
      reatt: 0,
      miss: 0,
      "run%": 68.95,
      "att%": 4.25,
      agent_turns: 3,
      wanting_owners: 3,
      starved_owners: 0,
      peak_demand_ratio: 1.5,
    });
    expect(s["idle%"]).toBeCloseTo(25.05, 2);
  });

  test("checks G1-G8", () => {
    const checks = checksOf(buildRun(input), input);
    expect(
      Object.fromEntries(
        Object.entries(checks).map(([k, v]) => [k, [v.value, v.pass]]),
      ),
    ).toEqual({
      G1: [1, false],
      G2: [3, true],
      G3: [4.25, false],
      G4: [0, true],
      G5: [0, true],
      G6: [1, true],
      G7: [2.62, false],
      G8: [null, null],
    });
  });
});

describe("the fake model's delay is off unless a load run sets it", () => {
  test("no product compose file sets FAKE_MESSAGES_LATENCY; the e2e overlay passes it through empty", async () => {
    const infra = (await readdir(join(root, "infra"))).filter((f) =>
      f.endsWith(".yml"),
    );
    for (const file of infra) {
      expect(await readFile(join(root, "infra", file), "utf8")).not.toContain(
        "FAKE_MESSAGES_LATENCY",
      );
    }
    const e2e = await readFile(join(root, "tests/e2e/compose.yml"), "utf8");
    expect(e2e).toMatch(/FAKE_MESSAGES_LATENCY: \$\{FAKE_MESSAGES_LATENCY:-\}/);
    expect(
      e2e.match(/EXECUTION_SLOT_LIMIT: \$\{E2E_EXECUTION_SLOT_LIMIT:-18\}/g),
    ).toHaveLength(2);
  });
});
