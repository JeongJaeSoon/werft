import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildRun,
  checksOf,
  type RunInput,
} from "../scripts/seat-load/report.ts";
import {
  arrivalTimes,
  type Opening,
  openingsOf,
  parseScenario,
  rngOf,
  scriptedTurn,
  turnSeconds,
} from "../scripts/seat-load/scenario.ts";

const root = join(import.meta.dir, "..");
const sceneDir = join(root, "scripts/seat-load/scenarios");
const scene = async (name: string) =>
  parseScenario(
    JSON.parse(await readFile(join(sceneDir, `${name}.json`), "utf8")),
  );

describe("seat-load scenes", () => {
  test("every scene file parses and is named after its id", async () => {
    const files = (await readdir(sceneDir))
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files).toHaveLength(11);
    for (const file of files) {
      const parsed = parseScenario(
        JSON.parse(await readFile(join(sceneDir, file), "utf8")),
      );
      expect(`${parsed.id}.json`).toBe(file);
    }
  });

  test("a scene without slots, one id of two kinds, or arrivals that do not fit is refused", () => {
    const turn = { p50_sec: 1, p90_sec: 2 };
    const base = {
      id: "x",
      description: "x",
      slots: 2,
      duration_sec: 10,
      seed: 1,
      owners: [{ id: "a", kind: "agent", turn }],
    };
    expect(() => parseScenario({ ...base, slots: undefined })).toThrow(
      "scenario slots",
    );
    expect(() =>
      parseScenario({
        ...base,
        owners: [...base.owners, { id: "a", kind: "person", turn }],
      }),
    ).toThrow("owners[1].kind");
    expect(() =>
      parseScenario({
        ...base,
        owners: [
          { id: "a", kind: "agent", sessions: 2, start_attached: 3, turn },
        ],
      }),
    ).toThrow("owners[0].start_attached");
    expect(() =>
      parseScenario({
        ...base,
        owners: [
          {
            id: "a",
            kind: "agent",
            count: 3,
            arrivals: { type: "fixed", at: [1, 2] },
            turn,
          },
        ],
      }),
    ).toThrow("owners[0].arrivals.at");
    expect(() => parseScenario({ ...base, window: [5, 20] })).toThrow(
      "scenario window",
    );
  });

  test("d-s4: four loops hold their slots, two people at 60 s, then one every 150 s", async () => {
    const openings = openingsOf(await scene("d-s4"), 3600);
    expect(openings.filter((o) => o.at === null).map((o) => o.owner)).toEqual([
      "G0",
      "G1",
      "G2",
      "G3",
    ]);
    expect(openings.filter((o) => o.at !== null).map((o) => o.at)).toEqual([
      60,
      62.5,
      ...Array.from({ length: 22 }, (_, i) => 120 + 150 * i),
    ]);
    expect(openings.at(-1)?.owner).toBe("q21");
  });

  test("e-s4: the same id on two lines numbers its owners apart by first_index", async () => {
    const openings = openingsOf(await scene("e-s4"), 3600);
    expect(openings.map((o) => [o.owner, o.at])).toEqual([
      ["G0", null],
      ["G1", null],
      ["G2", null],
      ["G3", null],
      ["G10", 0],
      ["G11", 0],
      ["G12", 0],
      ["G13", 0],
    ]);
  });

  test("S13-s4: one person owns four attached loops and a chat of 20 messages", async () => {
    const openings = openingsOf(await scene("S13-s4"), 3600);
    expect(new Set(openings.map((o) => o.owner))).toEqual(new Set(["O"]));
    expect(openings.map((o) => [o.at, o.kind, o.turns])).toEqual([
      [null, "agent", 1],
      [null, "agent", 1],
      [null, "agent", 1],
      [null, "agent", 1],
      [60, "person", 20],
    ]);
  });

  test("a shorter run opens only what arrives inside it", async () => {
    const s9 = await scene("S9-s4");
    expect(openingsOf(s9, 3720)).toHaveLength(16);
    expect(openingsOf(s9, 1200)).toHaveLength(8);
  });

  test("arrivals of each type, as the model hands them out", () => {
    const random = rngOf(3);
    expect(
      arrivalTimes({ type: "fixed", at: 60, every_sec: 2.5 }, 3, random),
    ).toEqual([60, 62.5, 65]);
    expect(arrivalTimes({ type: "fixed", at: [4, 1] }, 2, random)).toEqual([
      4, 1,
    ]);
    expect(arrivalTimes(undefined, 2, random)).toEqual([0, 0]);
    const burst = arrivalTimes(
      { type: "burst", from: 60, every_sec: 300, count: 2, spread_sec: 10 },
      5,
      random,
    );
    expect(burst.map((t) => Math.floor((t - 60) / 300))).toEqual([
      0, 0, 1, 1, 2,
    ]);
    expect(burst.every((t) => (t - 60) % 300 < 10)).toBe(true);
    const uniform = arrivalTimes(
      { type: "uniform", from: 0, to: 10 },
      4,
      random,
    );
    expect(uniform.every((t) => t >= 0 && t <= 10)).toBe(true);
    expect(arrivalTimes({ type: "ramp", from: 0, to: 100 }, 2, random)).toEqual(
      [50, 100 * Math.sqrt(0.75)],
    );
    const poisson = arrivalTimes(
      { type: "poisson", rate_per_min: 60 },
      100,
      random,
    );
    expect(poisson.every((t, i) => i === 0 || t > (poisson[i - 1] ?? 0))).toBe(
      true,
    );
    expect(poisson.at(-1)).toBeGreaterThan(70);
    expect(poisson.at(-1)).toBeLessThan(130);
  });

  test("turn lengths: sigma first, the tail at its rate, cut at max_sec", () => {
    const random = rngOf(9);
    const of = (turn: Opening["turn"], tail: Opening["tail"] = null) =>
      ({ turn, tail, ownerKind: "agent" }) as Opening;
    expect(turnSeconds(of({ p50_sec: 8, p90_sec: 8 }), random)).toBe(8);
    expect(turnSeconds(of({ p50_sec: 8, p90_sec: 99, sigma: 0 }), random)).toBe(
      8,
    );
    expect(
      turnSeconds(
        of({ p50_sec: 8, p90_sec: 8 }, { prob: 1, sec: 900 }),
        random,
      ),
    ).toBe(900);
    for (let i = 0; i < 200; i += 1) {
      expect(
        turnSeconds(of({ p50_sec: 30, p90_sec: 140, max_sec: 60 }), random),
      ).toBeLessThanOrEqual(60);
    }
  });

  test("a scripted turn spreads its time over calls of at most 30 s and asks where told", () => {
    const spec = (text: string) => JSON.parse(text.slice("GATE-SPEC ".length));
    const long = spec(scriptedTurn(75, null));
    expect(long.steps).toHaveLength(2);
    expect(long.steps.map((s: { delayMs: number }) => s.delayMs)).toEqual([
      25000, 25000,
    ]);
    expect(long.finalDelayMs).toBe(25000);
    const tools = (at: number) =>
      spec(scriptedTurn(90, at)).steps.map((s: { tool: string }) => s.tool);
    expect(tools(0)).toEqual(["AskUserQuestion", "Bash", "Bash"]);
    expect(tools(0.5)).toEqual(["Bash", "AskUserQuestion", "Bash"]);
    expect(tools(0.99)).toEqual(["Bash", "Bash", "AskUserQuestion"]);
    expect(spec(scriptedTurn(10, 0)).id).not.toBe(spec(scriptedTurn(10, 0)).id);
  });
});

describe("seat-load result", () => {
  // Two slots, 100 s. gA's loop holds a slot from before t0; gB's loop
  // arrives at 0 and loses its worker at 60; p0 says one thing at 61.
  const scenario = parseScenario({
    id: "t",
    description: "t",
    slots: 2,
    duration_sec: 100,
    seed: 1,
    overflow: 1.5,
    people_demand_pct: 10,
    checks: ["G1", "G2", "G3", "G5", "G6", "G7"],
    owners: [
      {
        id: "gA",
        kind: "agent",
        continuous: true,
        start_attached: true,
        turn: { p50_sec: 30, p90_sec: 140 },
      },
      {
        id: "gB",
        kind: "agent",
        continuous: true,
        arrivals: { type: "fixed", at: 0 },
        turn: { p50_sec: 30, p90_sec: 140 },
      },
      {
        id: "p0",
        kind: "person",
        arrivals: { type: "fixed", at: 61 },
        turn: { p50_sec: 8, p90_sec: 50 },
      },
    ],
  });
  const openings = openingsOf(scenario, 100);
  const loop = { ownerKind: "agent", kind: "agent", continuous: true } as const;
  const input: RunInput = {
    scenario,
    slots: 2,
    until: 100,
    window: [0, 100],
    sampleSec: 50,
    idleTimeoutSec: 1800,
    sessions: {
      A: { ...loop, owner: "gA", attached: true },
      B: { ...loop, owner: "gB", attached: false },
      P: {
        owner: "p0",
        ownerKind: "person",
        kind: "person",
        continuous: false,
        attached: false,
      },
    },
    fairOwners: ["gA", "gB"],
    turns: [
      { session_id: "A", sequence: 1, created: -5, started: -1, ended: 40 },
      { session_id: "A", sequence: 2, created: 30, started: 40.1, ended: 90 },
      { session_id: "A", sequence: 3, created: 80, started: null, ended: null },
      { session_id: "B", sequence: 1, created: 0, started: 5, ended: 50 },
      { session_id: "B", sequence: 2, created: 70, started: null, ended: null },
      { session_id: "P", sequence: 1, created: 61, started: 64, ended: 70 },
    ],
    launches: [
      {
        session_id: "A",
        reserved: -10,
        claimed: -2,
        released: null,
        drain_requested: null,
      },
      {
        session_id: "B",
        reserved: 1,
        claimed: 4,
        released: 60,
        drain_requested: 58,
      },
      {
        session_id: "P",
        reserved: 62,
        claimed: 63.5,
        released: null,
        drain_requested: null,
      },
    ],
    requests: [
      {
        session_id: "A",
        created: 50,
        answered: 55,
        settled: 56,
        parked: null,
        reason: null,
      },
    ],
  };

  test("waits run from a message to its turn's start; a loop counts its first message only", () => {
    const run = buildRun(input);
    expect(run.waits).toEqual([
      { arrived: 0, wait: 5, kind: "agent" },
      { arrived: 61, wait: 3, kind: "person" },
    ]);
    expect(run.neverServed).toEqual([]);
  });

  test("queue waits: wanting a slot while holding none, with the owner's state when it lined up", () => {
    expect(
      buildRun(input).queue.map((w) => [
        w.session,
        w.at,
        w.end,
        w.zero,
        w.m,
        w.q,
        w.k,
      ]),
    ).toEqual([
      ["B", 0, 1, true, 0, 1, 0],
      ["B", 70, null, true, 0, 1, 0],
      ["P", 61, 62, true, 0, 1, 0],
    ]);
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
      [0, 1, 1, 1, 0],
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
      "agents_running_total",
      "long_running",
      "handbacks",
      "yields",
      "bounces",
      "cache_miss",
      "crashes",
      "parks",
      "agents_running",
    ]);
  });

  test("metrics in seat_sim2.py's names; a question's wait is not run time, a slot-pressure stop is a B2 detach", () => {
    const run = buildRun(input);
    expect(run.metrics).toEqual({
      case: "t",
      policy: "real-FIFO",
      people_served: 1,
      people_never: 0,
      people_p50: 3,
      people_p95: 3,
      people_max: 3,
      agent_sessions_served: 1,
      agent_sessions_never: 0,
      agent_sessions_p50: 5,
      agent_sessions_p95: 5,
      agent_sessions_max: 5,
      hand: 0,
      yield: 0,
      bounce: 0,
      idle_det: 1,
      reatt: 0,
      miss: 0,
      "run%": 67.95,
      "att%": 3.25,
      agent_turns: 3,
      out_p50: null,
      out_p95: null,
    });
    expect(run.extra).toMatchObject({
      "ask%": 2.5,
      "held%": 98.5,
      parks: 0,
      "b2_loss%": 1,
    });
    expect(run.extra["idle%"]).toBeCloseTo(24.8, 3);
  });

  test("checks G1-G8 as the model scores FIFO", () => {
    const { checks, raw } = checksOf(buildRun(input), input, openings);
    expect(raw.theta).toBe(145.9);
    expect(raw.g1_worst_ratio).toBe(0.206);
    expect(
      Object.fromEntries(
        Object.entries(checks).map(([k, v]) => [
          k,
          v === null ? null : [v.value, v.pass, v.applies],
        ]),
      ),
    ).toEqual({
      G1: [0, true, true],
      G2: [3, true, true],
      G3a: [0, true, true],
      G3b: [1, null, false],
      G4: [0, null, false],
      G5: [0, true, true],
      G6: [67.95, null, false],
      G7: [null, null, false],
      G8: [null, null, false],
      G9: null,
    });
  });
});

describe("seat-load result with timed parks", () => {
  // One slot, 100 s. gX's turn asks twice at 4 and 6; at 10 its turn parks
  // with both questions and the worker gives the slot back at 11. The answer
  // comes at 60 and resumes in a new turn on a new slot.
  const scenario = parseScenario({
    id: "p",
    description: "p",
    slots: 1,
    duration_sec: 100,
    seed: 1,
    overflow: 1.5,
    people_demand_pct: 10,
    timed_park: true,
    checks: ["G1"],
    owners: [
      {
        id: "gX",
        kind: "agent",
        continuous: true,
        start_attached: true,
        turn: { p50_sec: 30, p90_sec: 140 },
      },
    ],
  });
  const question = (created: number) => ({
    session_id: "X",
    created,
    answered: 60,
    settled: 62,
    parked: 10,
    reason: null,
  });
  const input: RunInput = {
    scenario,
    slots: 1,
    until: 100,
    window: [0, 100],
    sampleSec: 50,
    idleTimeoutSec: 1800,
    sessions: {
      X: {
        owner: "gX",
        ownerKind: "agent",
        kind: "agent",
        continuous: true,
        attached: true,
      },
    },
    fairOwners: ["gX"],
    turns: [
      { session_id: "X", sequence: 1, created: -2, started: 0, ended: 10 },
      { session_id: "X", sequence: 2, created: 60, started: 62, ended: 80 },
    ],
    launches: [
      {
        session_id: "X",
        reserved: -5,
        claimed: -1,
        released: 11,
        drain_requested: null,
      },
      {
        session_id: "X",
        reserved: 60.5,
        claimed: 61.5,
        released: null,
        drain_requested: null,
      },
    ],
    requests: [question(4), question(6)],
  };

  test("a parked question is slot time only while its turn runs; its park is counted once and its slot's release is release time", () => {
    const run = buildRun(input);
    expect(run.metrics).toMatchObject({
      "run%": 22,
      "att%": 2,
      reatt: 1,
      out_p50: 51.5,
    });
    expect(run.extra).toMatchObject({
      "ask%": 6,
      "release%": 1,
      "held%": 50.5,
      parks: 1,
    });
    expect(run.extra["idle%"]).toBeCloseTo(20.5, 3);
    expect(run.samples.map((s) => s.parks)).toEqual([0, 1, 1]);
    // Run and ask time together never exceed the slot time held.
    expect(run.runPct).toBeGreaterThanOrEqual(0);
    expect(run.runPct).toBeLessThanOrEqual(100);
    expect(
      (run.metrics["run%"] as number) + (run.extra["ask%"] as number),
    ).toBeLessThanOrEqual(run.extra["held%"] as number);
  });
});

describe("the fake model's delay is off unless a load run sets it", () => {
  test("no product compose file sets FAKE_MESSAGES_LATENCY or FAKE_MESSAGES_BUCKET; the e2e overlay passes them through empty", async () => {
    const infra = (await readdir(join(root, "infra"))).filter((f) =>
      f.endsWith(".yml"),
    );
    for (const file of infra) {
      const text = await readFile(join(root, "infra", file), "utf8");
      expect(text).not.toContain("FAKE_MESSAGES_LATENCY");
      expect(text).not.toContain("FAKE_MESSAGES_BUCKET");
    }
    const e2e = await readFile(join(root, "tests/e2e/compose.yml"), "utf8");
    expect(e2e).toMatch(/FAKE_MESSAGES_LATENCY: \$\{FAKE_MESSAGES_LATENCY:-\}/);
    expect(e2e).toMatch(/FAKE_MESSAGES_BUCKET: \$\{FAKE_MESSAGES_BUCKET:-\}/);
    expect(
      e2e.match(/EXECUTION_SLOT_LIMIT: \$\{E2E_EXECUTION_SLOT_LIMIT:-18\}/g),
    ).toHaveLength(2);
  });
});
