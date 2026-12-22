import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RecordedRequest } from "../packages/testkit/src/fakes/anthropic.ts";
import { createAdmissionLog } from "../packages/testkit/src/fakes/bucket.ts";
import {
  callPlanOf,
  costOf,
  planOf,
} from "../packages/testkit/src/fakes/scripted-messages.ts";
import { createFakeSlackWebApi } from "../packages/testkit/src/fakes/slack.ts";
import {
  chatEvents,
  chatResult,
  conversationCellsOf,
  mentionRows,
  mentionText,
  playChat,
  postText,
  replyText,
  retriesAfterEnd,
  setUpChat,
  slackUserOf,
  stats,
} from "../scripts/seat-load/company-chat.ts";
import {
  admittedRequests,
  apiErrorRow,
  buildRun,
  checksOf,
  fakeDelaySec,
  lineWaits,
  type Planned,
  plannedTurn,
  RequestError,
  type RunInput,
  refusedRequests,
  turnResults,
} from "../scripts/seat-load/report.ts";
import {
  arrivalTimes,
  bucketSpecOf,
  companyTurn,
  modelOnlyNotes,
  type Opening,
  openingsOf,
  parseScenario,
  rngOf,
  scriptedTurn,
  turnSeconds,
  workSeconds,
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
    expect(files).toHaveLength(13);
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

// The shape of the Architect's company scenes (FORMAT.md), cut down.
const companyScene = () => ({
  id: "company-mini",
  description: "two people asking, one long agent job, a chat of four",
  slots: 2,
  duration_sec: 600,
  seed: 3,
  window: [60, 600],
  req_gap_sec: 20,
  provider: { rpm: 50, itpm: null, otpm: 8000, burst_sec: 30, order: "prio2" },
  chat: {
    slots: 1,
    channels: 2,
    people: 3,
    warm_sec: 60,
    mentions: [
      [90, 1],
      [30, 2],
    ],
    posts: [[45, 1]],
    replies: [[120, 0]],
  },
  owners: [
    {
      id: "p",
      kind: "person",
      count: 2,
      tag: "ask",
      arrivals: { type: "fixed", at: [100, 200] },
      turn: { p50_sec: 30 },
      model: { in_tok: 2000, out_tok: 100, class: 0 },
    },
    {
      id: "L",
      kind: "agent",
      continuous: true,
      tag: "bglong",
      arrivals: { type: "fixed", at: [10] },
      turn: { p50_sec: 60 },
      work: { p50_sec: 300, p90_sec: 600, min_sec: 120, max_sec: 900 },
      model: { in_tok: 500, out_tok: 50, class: 2 },
    },
  ],
});

const planOfTurn = (
  tag: string | null,
  seconds: number,
  more: Partial<NonNullable<ReturnType<Planned["get"]>>> = {},
) => ({
  tag,
  seconds,
  owner: "a",
  calls: 1,
  sleepSec: 0,
  asked: false,
  ...more,
});

function modelRequest(text: string, tools: unknown[] = []): RecordedRequest {
  return {
    body: {
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: [{ type: "text", text }] }],
      tools,
    },
    headers: {},
    path: "/v1/messages",
    signal: new AbortController().signal,
  } as unknown as RecordedRequest;
}
const asUser = (text: string) => [
  { role: "user", content: [{ type: "text", text }] },
];

describe("seat-load company scenes", () => {
  test("a company scene parses; its openings carry tag, model and work; its provider is the fake's bucket", () => {
    const s = parseScenario(companyScene());
    expect(
      openingsOf(s, 600)
        .map((o) => [o.owner, o.at, o.tag, o.model?.class, o.work?.p50_sec])
        .sort((a, b) => Number(a[1]) - Number(b[1])),
    ).toEqual([
      ["L", 10, "bglong", 2, 300],
      ["p0", 100, "ask", 0, undefined],
      ["p1", 200, "ask", 0, undefined],
    ]);
    expect(
      bucketSpecOf(s.provider ?? { rpm: null, itpm: null, otpm: null }),
    ).toBe("50:-:8000:30");
    expect(modelOnlyNotes(s).join("\n")).toContain("provider.order prio2");
    // The product takes two conversation cells at least.
    expect(modelOnlyNotes(s).join("\n")).toContain(
      "chat.slots 1 is below the product's least conversation_cells: the run used 2",
    );
    // A Slack account links to one member: each run's people are new users.
    expect(slackUserOf("a1b2c3d4", 7)).toBe("UA1B2C3D4P7");
    expect(slackUserOf("a1b2c3d4", 7)).toMatch(/^[UW][A-Z0-9]{1,20}$/);

    const broken = (
      change: (scene: ReturnType<typeof companyScene>) => void,
    ) => {
      const scene = companyScene();
      change(scene);
      return () => parseScenario(scene);
    };
    expect(
      broken((scene) => {
        scene.owners[0] = {
          ...scene.owners[0],
          model: { in_tok: 1, out_tok: 1, class: 3 },
        } as never;
      }),
    ).toThrow("owners[0].model.class");
    expect(
      broken((scene) => {
        scene.chat.mentions.push([10, 3]);
      }),
    ).toThrow("chat.mentions[2][1]");
    expect(
      broken((scene) => {
        scene.provider = { otpm: 1 } as never;
      }),
    ).toThrow("provider.rpm");
  });

  test("a scene with chat.slots 1 (s16) runs with 2 conversation cells and says so in its notes; 3 stays 3", () => {
    const s16 = parseScenario(companyScene());
    expect(s16.chat?.slots).toBe(1);
    expect(conversationCellsOf(s16.chat as NonNullable<typeof s16.chat>)).toBe(
      2,
    );
    expect(modelOnlyNotes(s16)).toContain(
      "chat.slots 1 is below the product's least conversation_cells: the run used 2",
    );

    const s32Scene = companyScene();
    s32Scene.chat.slots = 3;
    const s32 = parseScenario(s32Scene);
    expect(conversationCellsOf(s32.chat as NonNullable<typeof s32.chat>)).toBe(
      3,
    );
    expect(modelOnlyNotes(s32).join("\n")).not.toContain("least conversation");
  });

  describe("setUpChat's requests", () => {
    type Sent = { method: string; path: string; body: unknown };

    // Answers every call setUpChat makes, and records the ones it sends.
    const runSetUp = async (slots: number) => {
      const sent: Sent[] = [];
      const realFetch = globalThis.fetch;
      const json = (body: unknown, status = 200, headers = new Headers()) =>
        new Response(JSON.stringify(body), { status, headers });
      globalThis.fetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = new URL(String(input));
        const method = init?.method ?? "GET";
        const body =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        sent.push({ method, path: url.pathname, body });
        if (url.pathname === "/fake/config-tokens")
          return json({ refresh_token: "r" });
        if (url.pathname === "/fake/channels")
          return json({ channels: [{ id: "C1" }] });
        if (url.pathname === "/fake/oauth/authorize")
          return json({ state: "s", code: "c" });
        if (url.pathname.endsWith("/slack/app") && method === "GET")
          return json({ slack_app: { app_id: "A1" } });
        if (url.pathname.endsWith("/slack/install/start"))
          return json({ authorize_url: "http://slack.test/oauth?x=1" });
        if (url.pathname === "/v1/linked-accounts/slack/start") {
          const headers = new Headers();
          headers.append("set-cookie", "werft_slack_link=l; Path=/");
          return json(
            { authorize_url: "http://slack.test/consent?y=1" },
            200,
            headers,
          );
        }
        if (url.pathname === "/consent")
          return new Response(null, {
            status: 302,
            headers: { location: "http://app.test/back?code=c&state=s" },
          });
        if (url.pathname === "/v1/linked-accounts/slack/callback")
          return json({}, 201);
        return json({});
      }) as typeof fetch;
      try {
        const chat = parseScenario(companyScene()).chat as NonNullable<
          ReturnType<typeof parseScenario>["chat"]
        >;
        await setUpChat({
          apiUrl: "http://api.test",
          slackUrl: "http://slack.test",
          owner: { cookie: "owner" },
          workspaceId: "w",
          tag: "abc",
          chat: { ...chat, slots },
          makeAgent: async (slug) => ({ agentId: slug }),
          person: () => ({ cookie: "member" }),
        });
      } finally {
        globalThis.fetch = realFetch;
      }
      return sent;
    };

    test("a chat of 3 people and 2 channels makes channels of exactly those 3 users and links 3 members", async () => {
      const sent = await runSetUp(1);
      const channelCalls = sent.filter((r) => r.path === "/fake/channels");
      expect(channelCalls).toHaveLength(2);
      for (const call of channelCalls)
        expect(
          (call.body as { channels: { user_ids: string[] }[] }).channels[0]
            ?.user_ids,
        ).toEqual(["UABCP0", "UABCP1", "UABCP2"]);
      expect(
        sent.filter((r) => r.path === "/v1/linked-accounts/slack/callback"),
      ).toHaveLength(3);
      expect(sent.filter((r) => r.path === "/consent")).toHaveLength(3);
    });

    test("each channel's agent gets a token budget of its own before its app, and no team budget is set", async () => {
      const sent = await runSetUp(1);
      const budgets = sent.filter((r) => r.path.endsWith("/budget-limit"));
      expect(budgets).toEqual([
        {
          method: "PUT",
          path: "/v1/agents/seat-abc-ch0/budget-limit",
          body: { cost_usd: null, tokens: 1_000_000_000_000 },
        },
        {
          method: "PUT",
          path: "/v1/agents/seat-abc-ch1/budget-limit",
          body: { cost_usd: null, tokens: 1_000_000_000_000 },
        },
      ]);
      const paths = sent.map((r) => r.path);
      expect(
        paths.indexOf("/v1/agents/seat-abc-ch0/budget-limit"),
      ).toBeLessThan(paths.indexOf("/v1/agents/seat-abc-ch0/slack/app"));
    });

    test("setUpChat patches conversation_cells to 2 for chat.slots 1 (s16) and to 3 for chat.slots 3", async () => {
      const patches = async (slots: number) =>
        (await runSetUp(slots)).filter((r) => r.method === "PATCH");
      expect(await patches(1)).toEqual([
        {
          method: "PATCH",
          path: "/v1/installation-config",
          body: { conversation_cells: 2 },
        },
      ]);
      expect(await patches(3)).toEqual([
        {
          method: "PATCH",
          path: "/v1/installation-config",
          body: { conversation_cells: 3 },
        },
      ]);
    });
  });

  test("a company turn calls the model every req_gap_sec, each call carrying the group's tokens and class", () => {
    const model = { in_tok: 2000, out_tok: 100, class: 0 };
    const turn = companyTurn(65, null, 20, model);
    const plan = planOf(asUser(turn.text));
    expect(plan?.spec.id).toBe(turn.id);
    expect(
      plan?.spec.steps.map(
        (step) => (step.input as { command: string }).command,
      ),
    ).toEqual(["sleep 21.7", "sleep 21.7", "sleep 21.7"]);
    expect(costOf(modelRequest(turn.text, [{ name: "Bash" }]))).toEqual({
      input: 2000,
      output: 100,
      class: 0,
    });

    const asking = planOf(asUser(companyTurn(65, 0.5, 20, model).text));
    expect(asking?.spec.steps.map((step) => step.tool)).toEqual([
      "Bash",
      "Bash",
      "AskUserQuestion",
      "Bash",
    ]);
    expect(
      planOf(asUser(companyTurn(5, null, 20, model).text))?.spec.steps,
    ).toEqual([]);
  });

  test("a turn no longer than req_gap_sec is one model call the fake holds for the turn's length; a longer one spends it in tools", () => {
    const model = { in_tok: 2000, out_tok: 100, class: 0 };
    const short = planOf(asUser(companyTurn(12.3456, null, 20, model).text));
    expect(short?.spec.steps).toEqual([]);
    expect(short?.spec.finalDelayMs).toBe(12346);
    expect(
      planOf(asUser(companyTurn(20, null, 20, model).text))?.spec.finalDelayMs,
    ).toBe(20000);
    // Asked mid-turn: the answer comes first, then the held last call.
    const asking = planOf(asUser(companyTurn(8, 0.5, 20, model).text));
    expect(asking?.spec.steps.map((step) => step.tool)).toEqual([
      "AskUserQuestion",
    ]);
    expect(asking?.spec.finalDelayMs).toBe(8000);
    expect(
      planOf(asUser(companyTurn(65, null, 20, model).text))?.spec.finalDelayMs,
    ).toBeUndefined();
  });

  test("turn_results: each company turn's status, the product's reason and the seconds it ran next to the scene's", () => {
    const ask = `seat-${crypto.randomUUID()}`;
    const job = `seat-${crypto.randomUUID()}`;
    const running = `seat-${crypto.randomUUID()}`;
    const session = crypto.randomUUID();
    const planned = new Map([
      [ask, planOfTurn("ask", 12.346)],
      [job, planOfTurn("bglong", 300)],
      [running, planOfTurn("ask", 5)],
    ]);
    const row = { session_id: session, reason: null, started: 10, ended: null };
    expect(
      turnResults(
        [
          {
            ...row,
            spec_id: ask,
            sequence: 1,
            status: "completed",
            ended: 22.4,
          },
          {
            ...row,
            spec_id: job,
            sequence: 2,
            status: "failed",
            reason: "api_error",
            ended: 13.25,
          },
          { ...row, spec_id: running, sequence: 3, status: "running" },
          // Not a turn this run sent.
          {
            ...row,
            spec_id: `seat-${crypto.randomUUID()}`,
            sequence: 4,
            status: "completed",
          },
        ],
        planned,
      ),
    ).toEqual([
      {
        spec_id: ask,
        tag: "ask",
        session_id: session,
        sequence: 1,
        planned_sec: 12.35,
        status: "completed",
        succeeded: true,
        reason: null,
        ran_sec: 12.4,
      },
      {
        spec_id: job,
        tag: "bglong",
        session_id: session,
        sequence: 2,
        planned_sec: 300,
        status: "failed",
        succeeded: false,
        reason: "api_error",
        ran_sec: 3.25,
      },
      {
        spec_id: running,
        tag: "ask",
        session_id: session,
        sequence: 3,
        planned_sec: 5,
        status: "running",
        succeeded: false,
        reason: null,
        ran_sec: null,
      },
    ]);
  });

  test("refused_requests: each 429 by time from the run's start, class (a person waits or not) and spec, counting what the log let go", () => {
    const ask = `seat-${crypto.randomUUID()}`;
    const started = Date.parse("2026-12-07T09:00:00.000Z");
    const planned = new Map([[ask, planOfTurn("ask", 10)]]);
    expect(
      refusedRequests(
        [
          { n: 5, at: "2026-12-07T09:00:03.500Z", spec_id: "m1", class: 2 },
          { n: 3, at: "2026-12-07T09:00:01.250Z", spec_id: ask, class: 0 },
          { n: 6, at: "2026-12-07T08:59:59.000Z", spec_id: null, class: null },
        ],
        started,
        planned,
      ),
    ).toEqual({
      missed: 3,
      requests: [
        { t_sec: 1.25, class: 0, person_waits: true, spec_id: ask, tag: "ask" },
        { t_sec: 3.5, class: 2, person_waits: false, spec_id: "m1", tag: null },
        {
          t_sec: -1,
          class: null,
          person_waits: false,
          spec_id: null,
          tag: null,
        },
      ],
    });
    expect(refusedRequests([], started, planned)).toEqual({
      missed: 0,
      requests: [],
    });
  });

  test("admitted_requests: each request the fake let through by time, class and tokens; past its 1,000 kept the run counts the rest as missed", () => {
    const ask = `seat-${crypto.randomUUID()}`;
    const started = Date.parse("2026-12-13T09:00:00.000Z");
    const planned = new Map([[ask, planOfTurn("ask", 10)]]);
    let at = started;
    const log = createAdmissionLog(1000, () => {
      at += 250;
      return new Date(at);
    });
    for (let i = 0; i < 1500; i += 1)
      log.add(i % 2 === 0 ? ask : "m1", {
        input: i % 2 === 0 ? 6000 : 4000,
        output: i % 2 === 0 ? 300 : 150,
        class: i % 2 === 0 ? 0 : 2,
      });
    // The run read nothing until all 1,500 were in: the first 500 fell off.
    const admitted = admittedRequests(log.after(0), started, planned);
    expect(admitted.missed).toBe(500);
    expect(admitted.requests).toHaveLength(1000);
    expect(admitted.requests.slice(0, 2)).toEqual([
      {
        t_sec: 125.25,
        class: 0,
        person_waits: true,
        spec_id: ask,
        tag: "ask",
        input_tokens: 6000,
        output_tokens: 300,
      },
      {
        t_sec: 125.5,
        class: 2,
        person_waits: false,
        spec_id: "m1",
        tag: null,
        input_tokens: 4000,
        output_tokens: 150,
      },
    ]);
    // Read again past the last one held: nothing new, nothing more missed.
    const held = log.after(0);
    expect(log.after(held.at(-1)?.n ?? 0)).toEqual([]);
    expect(admittedRequests([], started, planned)).toEqual({
      missed: 0,
      requests: [],
    });
  });

  test("a company turn says how many calls it makes and how long its tools run between two", () => {
    const model = { in_tok: 2000, out_tok: 100, class: 2 };
    const long = companyTurn(65, null, 20, model);
    expect(long.calls).toBe(4);
    expect(long.sleepSec).toBeCloseTo(21.667, 3);
    // A question is one more call after its answer.
    expect(companyTurn(65, 0.5, 20, model).calls).toBe(5);
    const short = companyTurn(12.3, null, 20, model);
    expect([short.calls, short.sleepSec]).toEqual([1, 0]);
    expect(companyTurn(12.3, 0.5, 20, model).calls).toBe(2);
  });

  test("a planned turn carries its opening's owner and tag, the turn's calls and tool time, and whether it asked", () => {
    const model = { in_tok: 2000, out_tok: 100, class: 2 };
    const turn = companyTurn(65, 0.5, 20, model);
    expect(plannedTurn({ tag: "bghot", owner: "hot" }, 65, turn, true)).toEqual(
      {
        tag: "bghot",
        seconds: 65,
        owner: "hot",
        calls: 5,
        sleepSec: turn.sleepSec,
        asked: true,
      },
    );
    expect(
      plannedTurn(
        { tag: null, owner: "p0" },
        12,
        { calls: 1, sleepSec: 0 },
        false,
      ),
    ).toEqual({
      tag: null,
      seconds: 12,
      owner: "p0",
      calls: 1,
      sleepSec: 0,
      asked: false,
    });
  });

  test("fakeDelaySec: a fixed delay, a log-normal one's median, else none", () => {
    expect(fakeDelaySec("fixed:2000")).toBe(2);
    expect(fakeDelaySec(" fixed:2000 ")).toBe(2);
    expect(fakeDelaySec("lognormal:1500:4000")).toBe(1.5);
    expect(fakeDelaySec("")).toBe(0);
    expect(fakeDelaySec(undefined)).toBe(0);
    expect(fakeDelaySec("slow:3000")).toBe(0);
    expect(fakeDelaySec("fixed:x")).toBe(0);
  });

  describe("line_wait: how long each agent's model calls stood in the provider's line", () => {
    const started = Date.parse("2026-12-16T09:00:00.000Z");
    const id = () => `seat-${crypto.randomUUID()}`;
    const input = {
      delaySec: 2,
      startedMs: started,
      window: [300, 1500] as [number, number],
    };
    let n = 0;
    const admit = (spec: string | null, sec: number) => {
      n += 1;
      return {
        n,
        at: new Date(started + sec * 1000).toISOString(),
        spec_id: spec,
        class: 2,
        input_tokens: 500,
        output_tokens: 50,
      };
    };

    test("each later call's wait is its gap to the call before, less the tools and the fake's delay; the first call and calls before the window are left out", () => {
      const hot = id();
      const early = id();
      const calm = id();
      const planned: Planned = new Map([
        [
          hot,
          planOfTurn("bghot", 60, { owner: "hot", calls: 4, sleepSec: 20 }),
        ],
        [
          early,
          planOfTurn("bghot", 60, { owner: "hot", calls: 2, sleepSec: 20 }),
        ],
        [calm, planOfTurn("bg", 60, { owner: "bg0", calls: 3, sleepSec: 30 })],
      ]);
      const waits = lineWaits(
        [
          admit(hot, 400),
          admit(hot, 450),
          admit(hot, 480),
          admit(hot, 560),
          admit(calm, 400),
          admit(calm, 431),
          admit(calm, 465),
          // Its second call comes before the window starts.
          admit(early, 100),
          admit(early, 160),
          // Not a turn this run planned.
          admit("m1", 420),
          admit(null, 421),
        ],
        planned,
        input,
      );
      expect(waits.by_agent).toEqual({
        hot: { tag: "bghot", calls: 3, p50: 28, p95: 58, max: 58 },
        // 31 - 30 - 2 is below 0: the delay is a median, so a wait is cut there.
        bg0: { tag: "bg", calls: 2, p50: 0, p95: 2, max: 2 },
      });
      expect(waits.by_tag).toEqual({
        bghot: { agents: 1, calls: 3, p50: 28, p95: 58, max: 58 },
        bg: { agents: 1, calls: 2, p50: 0, p95: 2, max: 2 },
      });
      expect(waits.skipped_turns).toBe(0);
      expect(waits.fake_delay_sec).toBe(2);
    });

    test("a group's agents count and their waits pool: two agents of one tag give agents 2 and every call; an agent with no tag goes to none", () => {
      const [one, two, loose] = [id(), id(), id()] as [string, string, string];
      const planned: Planned = new Map([
        [one, planOfTurn("bg", 60, { owner: "bg0", calls: 3 })],
        [two, planOfTurn("bg", 60, { owner: "bg1", calls: 3 })],
        [loose, planOfTurn(null, 60, { owner: "p1", calls: 2 })],
      ]);
      const waits = lineWaits(
        [
          admit(one, 400),
          admit(one, 410),
          admit(one, 440),
          admit(two, 500),
          admit(two, 520),
          admit(two, 580),
          admit(loose, 600),
          admit(loose, 605),
        ],
        planned,
        { ...input, delaySec: 0 },
      );
      expect(waits.by_agent.bg0).toMatchObject({ calls: 2, p50: 10, max: 30 });
      expect(waits.by_agent.bg1).toMatchObject({ calls: 2, p50: 20, max: 60 });
      expect(waits.by_tag).toEqual({
        bg: { agents: 2, calls: 4, p50: 20, p95: 60, max: 60 },
        none: { agents: 1, calls: 1, p50: 5, p95: 5, max: 5 },
      });
    });

    test("p50, p95 and max tell apart when a turn waits many times", () => {
      const turn = id();
      const planned: Planned = new Map([
        [turn, planOfTurn("bg", 600, { owner: "bg0", calls: 22 })],
      ]);
      // Call i comes i seconds after the call before it, so the waits are 1 to 21.
      let at = 400;
      const admissions = [admit(turn, at)];
      for (let gap = 1; gap <= 21; gap += 1) {
        at += gap;
        admissions.push(admit(turn, at));
      }
      const { by_agent, by_tag } = lineWaits(admissions, planned, {
        ...input,
        delaySec: 0,
      });
      const expected = { calls: 21, p50: 11, p95: 20, max: 21 };
      expect(by_agent.bg0).toMatchObject(expected);
      expect(by_tag.bg).toMatchObject(expected);
    });

    test("a call admitted exactly when the window starts or ends counts", () => {
      const [first, last] = [id(), id()] as [string, string];
      const planned: Planned = new Map([
        [first, planOfTurn("bg", 60, { owner: "bg0", calls: 2 })],
        [last, planOfTurn("bg", 60, { owner: "bg0", calls: 2 })],
      ]);
      const waits = lineWaits(
        [
          admit(first, 290),
          admit(first, 300),
          admit(last, 1490),
          admit(last, 1500),
        ],
        planned,
        { ...input, delaySec: 0 },
      );
      expect(waits.by_agent.bg0).toMatchObject({ calls: 2, p50: 10 });
    });

    test("a call admitted after the window ends is left out", () => {
      const late = id();
      const planned: Planned = new Map([
        [late, planOfTurn("bg", 60, { owner: "bg0", calls: 3, sleepSec: 30 })],
      ]);
      const waits = lineWaits(
        [admit(late, 1400), admit(late, 1440), admit(late, 1600)],
        planned,
        input,
      );
      expect(waits.by_agent.bg0?.calls).toBe(1);
    });

    test("an agent is told from the others by its name, a group by its tag; a turn with a question or a retried call is skipped and counted", () => {
      const turns = [id(), id(), id(), id()];
      const [flood, quiet, asked, retried] = turns as [
        string,
        string,
        string,
        string,
      ];
      const planned: Planned = new Map([
        [flood, planOfTurn("bghot", 60, { owner: "hot", calls: 2 })],
        [quiet, planOfTurn("bg", 60, { owner: "bg3", calls: 2 })],
        [asked, planOfTurn("ask", 30, { owner: "p0", calls: 2, asked: true })],
        [retried, planOfTurn("bg", 60, { owner: "bg4", calls: 2 })],
      ]);
      const waits = lineWaits(
        [
          admit(flood, 400),
          admit(flood, 520),
          admit(quiet, 400),
          admit(quiet, 410),
          admit(asked, 500),
          admit(asked, 900),
          admit(retried, 500),
          admit(retried, 520),
          admit(retried, 540),
        ],
        planned,
        { ...input, delaySec: 0 },
      );
      expect(waits.by_agent.hot?.p50).toBe(120);
      expect(waits.by_agent.bg3?.p50).toBe(10);
      expect(Object.keys(waits.by_agent).sort()).toEqual(["bg3", "hot"]);
      expect(waits.by_tag.bghot?.p50).toBe(120);
      expect(waits.by_tag.bg?.p50).toBe(10);
      expect(waits.skipped_turns).toBe(2);
    });

    test("a turn the run read only part of still gives the waits of the calls it has, and no admissions give no agents", () => {
      const open = id();
      const planned: Planned = new Map([
        [open, planOfTurn("bg", 90, { owner: "bg0", calls: 4, sleepSec: 30 })],
      ]);
      const partial = lineWaits([admit(open, 600), admit(open, 640)], planned, {
        ...input,
        delaySec: 0,
      });
      expect(partial.by_agent.bg0).toEqual({
        tag: "bg",
        calls: 1,
        p50: 10,
        p95: 10,
        max: 10,
      });
      expect(lineWaits([], planned, input)).toEqual({
        fake_delay_sec: 2,
        window: [300, 1500],
        skipped_turns: 0,
        by_agent: {},
        by_tag: {},
      });
    });
  });

  test("agent-flood scenes: one hot agent opens 1, 2 or 5 times the background sessions and nothing else differs", async () => {
    const scenes = await Promise.all(
      ["agent-flood-x1", "agent-flood-x2", "agent-flood-x5"].map(scene),
    );
    const hotSessions = scenes.map(
      (s) => s.owners.find((o) => o.id === "hot")?.sessions,
    );
    expect(hotSessions).toEqual([2, 4, 10]);
    const rest = (s: (typeof scenes)[number]) =>
      JSON.stringify({
        ...s,
        id: "",
        description: "",
        owners: s.owners.map((o) =>
          o.id === "hot" ? { ...o, sessions: 0 } : o,
        ),
      });
    expect(new Set(scenes.map(rest)).size).toBe(1);
    for (const s of scenes) {
      const holding = openingsOf(s, s.duration_sec).filter(
        (o) => o.at === null,
      );
      // Every loop holds a slot from t0, so the line is the only thing that waits, and the four people fit.
      expect(holding.length + 4).toBeLessThanOrEqual(s.slots);
      expect(holding.every((o) => o.model?.class === 2 && o.continuous)).toBe(
        true,
      );
      expect(bucketSpecOf(s.provider as NonNullable<typeof s.provider>)).toBe(
        "30:-:-:20",
      );
      expect(s.owners.find((o) => o.id === "hot")?.tag).toBe("bghot");
    }
  });

  test("a long job's work is log-normal from p50 and p90, held within min and max", () => {
    const random = rngOf(11);
    const work = { p50_sec: 300, p90_sec: 600, min_sec: 120, max_sec: 900 };
    const drawn = Array.from({ length: 4000 }, () => workSeconds(work, random));
    expect(Math.min(...drawn)).toBeGreaterThanOrEqual(120);
    expect(Math.max(...drawn)).toBeLessThanOrEqual(900);
    const sorted = [...drawn].sort((a, b) => a - b);
    expect(sorted[2000]).toBeGreaterThan(270);
    expect(sorted[2000]).toBeLessThan(330);
    expect(workSeconds({ p50_sec: 50 }, random)).toBe(50);
  });

  test("chat events replay in time order; a mention, a post and a reply carry what the fake model reads", () => {
    const s = parseScenario(companyScene());
    expect(s.chat && chatEvents(s.chat)).toEqual([
      { at: 30, kind: "mention", who: 2 },
      { at: 45, kind: "post", who: 1 },
      { at: 90, kind: "mention", who: 1 },
      { at: 120, kind: "reply", who: 0 },
    ]);
    const tools = [{ name: "mcp__conversation__reply" }];

    const mention = mentionText("UA0FAKE1BOT", "m1");
    expect(mention.startsWith("<@UA0FAKE1BOT> ")).toBe(true);
    expect(planOf(asUser(mention))?.spec.steps).toEqual([
      {
        tool: "mcp__conversation__reply",
        input: { body: "load answer", reason: "asked directly" },
      },
    ]);
    expect(costOf(modelRequest(mention, tools))).toEqual({
      input: 6000,
      output: 300,
      class: 0,
    });

    const post = postText("p1");
    expect(JSON.parse(callPlanOf(asUser(post))?.spec.reply ?? "")).toEqual({
      decision: "quiet",
      reason: "human_conversation",
    });
    expect(costOf(modelRequest(post))).toEqual({
      input: 4000,
      output: 150,
      class: 2,
    });

    const reply = replyText("r1", "1796578365.000002");
    expect(JSON.parse(callPlanOf(asUser(reply))?.spec.reply ?? "")).toEqual({
      decision: "speak",
      reason: "needs_agent",
      reply_to: "1796578365.000002",
    });
    expect(costOf(modelRequest(reply))).toEqual({
      input: 4000,
      output: 150,
      class: 1,
    });
    expect(planOf(asUser(reply))?.spec.id).toBe("r1-turn");
    expect(costOf(modelRequest(reply, tools)).class).toBe(1);
  });

  test("first answers count after the warm-up: over 10 s, failed past 120 s, unanswered at the end", () => {
    const asked = [
      { at: 30, sentMs: 0, answeredMs: 5_000 },
      { at: 100, sentMs: 1_000, answeredMs: 4_000 },
      { at: 200, sentMs: 2_000, answeredMs: 14_000 },
      { at: 300, sentMs: 3_000, answeredMs: 130_000 },
      { at: 400, sentMs: 200_000, answeredMs: null },
    ];
    expect(chatResult(asked, 60, 250_000)).toEqual({
      asked: 4,
      answered: 3,
      failed_120s: 1,
      unanswered_at_end: 1,
      over_10s: 2,
      first_answer: stats([3, 12, 127]),
    });
    expect(stats([3, 12, 127])).toEqual({
      n: 3,
      p50: 12,
      p95: 127,
      p99: 127,
      max: 127,
      mean: 47.33,
    });
    expect(chatResult(asked, 60, 320_001).failed_120s).toBe(2);
    expect(stats([])).toEqual({
      n: 0,
      p50: null,
      p95: null,
      p99: null,
      max: null,
      mean: null,
    });
  });

  describe("playChat's events", () => {
    // One mention at scene second 0, to an events endpoint answering `statuses` in turn.
    // "no answer": the mock got none from the endpoint. Waits of 60 s or more
    // are recorded and skipped, the clock moved on by them; `answerFirst`
    // posts the agent's answer on the first try, so a mention whose every
    // try fails still ends the play.
    const playOne = async (
      statuses: (number | "no answer")[],
      answerFirst = false,
    ) => {
      const agentId = crypto.randomUUID();
      const sent: Record<string, unknown>[] = [];
      const posted: { method: string; channelId: string; threadTs: string }[] =
        [];
      const errors: ReturnType<typeof apiErrorRow>[] = [];
      const waits: number[] = [];
      const realFetch = globalThis.fetch;
      const realSleep = Bun.sleep;
      const realNow = Date.now;
      let skippedMs = 0;
      Date.now = () => realNow() + skippedMs;
      (Bun as { sleep: unknown }).sleep = (ms: number) => {
        if (ms < 60_000) return realSleep(ms);
        waits.push(ms);
        skippedMs += ms;
        return Promise.resolve();
      };
      globalThis.fetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = new URL(String(input));
        if (url.pathname === "/fake/events") {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          > & { event: { channel: string; ts: string } };
          const status = statuses[sent.length] ?? 200;
          sent.push(body);
          if (status === 200 || (answerFirst && sent.length === 1))
            posted.push({
              method: "chat.postMessage",
              channelId: body.event.channel,
              threadTs: body.event.ts,
            });
          if (status === "no answer")
            return new Response("fetch failed", { status: 500 });
          return Response.json({ ok: true, status });
        }
        if (url.pathname === "/fake/messages")
          return Response.json({
            messages: posted.slice(Number(url.searchParams.get("after"))),
          });
        return new Response("not found", { status: 404 });
      }) as typeof fetch;
      try {
        const startedMs = Date.now();
        const chat = await playChat({
          slackUrl: "http://slack.test",
          chat: {
            slots: 1,
            channels: 1,
            people: 1,
            mentions: [[0, 0]],
            posts: [],
            replies: [],
          },
          channels: [{ agentId, appId: "A1", id: "C1" }],
          tag: "abc",
          startedMs,
          stopAtMs: startedMs + 200,
          random: rngOf(1),
          onError: (error) =>
            errors.push(apiErrorRow(error, startedMs, startedMs)),
        });
        return { agentId, sent, errors, waits, chat };
      } finally {
        globalThis.fetch = realFetch;
        (Bun as { sleep: unknown }).sleep = realSleep;
        Date.now = realNow;
      }
    };

    test("an event the endpoint answers 503 goes again with retry_num 1 and the same event_id, and the 503 is an API error", async () => {
      const { agentId, sent, errors, chat } = await playOne([503, 200]);
      expect(
        sent.map((body) => [body.url, body.event_id, body.retry_num]),
      ).toEqual([
        [`http://api:3000/v1/slack/events/${agentId}`, "Evabc1", undefined],
        [`http://api:3000/v1/slack/events/${agentId}`, "Evabc1", 1],
      ]);
      expect(errors).toEqual([
        { t_sec: 0, route: "POST /v1/slack/events/:id", status: 503 },
      ]);
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([
        [
          [0, 503],
          [1, 200],
        ],
      ]);
      expect(chat.answered).toBe(1);
    }, 15_000);

    test("an event the endpoint takes goes once, with no retry_num", async () => {
      const { sent, errors, chat } = await playOne([200]);
      expect(sent.map((body) => [body.event_id, body.retry_num])).toEqual([
        ["Evabc1", undefined],
      ]);
      expect(errors).toEqual([]);
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([[[0, 200]]]);
    }, 15_000);

    test("an event the endpoint never takes goes four times as Slack sends it: retry_num 1 at once, 2 after 60 s, 3 after 300 s, one event_id, four API errors", async () => {
      const { sent, errors, waits, chat } = await playOne(
        [503, 503, 503, 503],
        true,
      );
      expect(sent.map((body) => [body.event_id, body.retry_num])).toEqual([
        ["Evabc1", undefined],
        ["Evabc1", 1],
        ["Evabc1", 2],
        ["Evabc1", 3],
      ]);
      expect(waits).toEqual([60_000, 300_000]);
      expect(errors).toEqual(
        Array(4).fill({
          t_sec: 0,
          route: "POST /v1/slack/events/:id",
          status: 503,
        }),
      );
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([
        [
          [0, 503],
          [1, 503],
          [2, 503],
          [3, 503],
        ],
      ]);
      // The scene ended 0.2 s in: retries 2 and 3 went 60 s and 360 s on.
      expect(chat.retries_after_end).toEqual({
        retries: 2,
        last_retry_sec: chat.mentions[0]?.responses[3]?.t_sec,
      });
      expect(chat.retries_after_end.last_retry_sec).toBeGreaterThanOrEqual(360);
      expect(chat.retries_after_end.last_retry_sec).toBeLessThan(361);
    }, 15_000);

    test("a 500, a 429 and no answer at all are sent again just as a 503 is", async () => {
      for (const status of [500, 429] as const) {
        const { sent, errors } = await playOne(Array(4).fill(status), true);
        expect(sent.map((body) => body.retry_num)).toEqual([
          undefined,
          1,
          2,
          3,
        ]);
        expect(errors.map((e) => e.status)).toEqual([
          status,
          status,
          status,
          status,
        ]);
      }
      const { sent, errors, chat } = await playOne(
        Array(4).fill("no answer"),
        true,
      );
      expect(sent.map((body) => body.retry_num)).toEqual([undefined, 1, 2, 3]);
      expect(errors).toEqual(
        Array(4).fill({ t_sec: 0, route: "POST /fake/events", status: 500 }),
      );
      expect(chat.mentions[0]?.responses.map((r) => r.status)).toEqual([
        null,
        null,
        null,
        null,
      ]);
    }, 15_000);
  });

  test("retries_after_end: the retries of any event that went at or after the scene's end, and when the last retry went", () => {
    const started = Date.parse("2026-12-13T09:00:00.000Z");
    const stopAt = started + 600_000;
    expect(
      retriesAfterEnd(
        [
          { retryNum: 0, sentMs: started + 590_000, status: 503 },
          { retryNum: 1, sentMs: started + 590_200, status: 503 },
          { retryNum: 2, sentMs: started + 650_250, status: 503 },
          { retryNum: 3, sentMs: started + 950_300, status: 200 },
          { retryNum: 0, sentMs: started + 599_000, status: 200 },
          { retryNum: 1, sentMs: started + 100_000, status: 503 },
          { retryNum: 2, sentMs: started + 160_000, status: 200 },
          { retryNum: 0, sentMs: started + 601_000, status: 503 },
          // Exactly at the end: it counts.
          { retryNum: 1, sentMs: stopAt, status: 503 },
        ],
        started,
        stopAt,
      ),
    ).toEqual({ retries: 3, last_retry_sec: 950.3 });
    expect(
      retriesAfterEnd(
        [{ retryNum: 0, sentMs: started + 10, status: 200 }],
        started,
        stopAt,
      ),
    ).toEqual({ retries: 0, last_retry_sec: null });
  });

  test("the mock Slack names why an event's last delivery failed on its retry: http_error for an answer outside 2xx, http_timeout for none", async () => {
    let answer = 503;
    const seen: (string | null)[][] = [];
    const endpoint = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        seen.push([
          request.headers.get("X-Slack-Retry-Num"),
          request.headers.get("X-Slack-Retry-Reason"),
        ]);
        return new Response(null, { status: answer });
      },
    });
    // Below the ephemeral range and never listened on. A port a stopped
    // listener freed can be handed to the next listener of this process, and
    // a connection it accepts is not a refusal.
    const goneUrl = "http://127.0.0.1:1/v1/slack/events/a";
    const slack = createFakeSlackWebApi();
    slack.apps.set("A1", {
      appId: "A1",
      clientId: "c1",
      clientSecret: crypto.randomUUID(),
      signingSecret: crypto.randomUUID(),
      manifest: null,
      botTokens: [],
    });
    const url = `http://127.0.0.1:${endpoint.port}/v1/slack/events/a`;
    try {
      const send = (eventId: string, retryNum?: number, to = url) =>
        slack.sendEvent({
          url: to,
          appId: "A1",
          eventId,
          event: { type: "app_mention" },
          ...(retryNum === undefined ? {} : { retryNum }),
        });
      expect((await send("Ev1")).status).toBe(503);
      answer = 200;
      expect((await send("Ev1", 1)).status).toBe(200);
      // Answered 503, then not at all: the retry names the latest failure.
      answer = 503;
      await send("Ev2");
      // A refusal is at once; a delivery still waiting after 2 s was not
      // refused (a host that drops the connection attempt), and fails here
      // rather than at the mock's 10 s timeout.
      await expect(
        Promise.race([
          send("Ev2", 1, goneUrl),
          Bun.sleep(2_000).then(() => "no refusal within 2 s"),
        ]),
      ).rejects.toThrow();
      answer = 200;
      await send("Ev2", 2);
      expect(seen).toEqual([
        [null, null],
        ["1", "http_error"],
        [null, null],
        ["2", "http_timeout"],
      ]);
    } finally {
      await endpoint.stop(true);
    }
  });

  test("mentions: when each was sent, every try's retry number and status, and when it was answered, in seconds from the scene's start", () => {
    const started = Date.parse("2026-12-13T09:00:00.000Z");
    expect(
      mentionRows(
        [
          {
            at: 30,
            sentMs: started + 30_010,
            answeredMs: null,
            tries: [
              { retryNum: 0, sentMs: started + 30_010, status: 503 },
              { retryNum: 1, sentMs: started + 30_450, status: null },
              { retryNum: 2, sentMs: started + 90_500, status: 503 },
              { retryNum: 3, sentMs: started + 390_600, status: 503 },
            ],
          },
          {
            at: 90,
            sentMs: started + 90_020,
            answeredMs: started + 93_270,
            tries: [{ retryNum: 0, sentMs: started + 90_020, status: 200 }],
          },
        ],
        started,
      ),
    ).toEqual([
      {
        at: 30,
        sent_sec: 30.01,
        responses: [
          { retry_num: 0, t_sec: 30.01, status: 503 },
          { retry_num: 1, t_sec: 30.45, status: null },
          { retry_num: 2, t_sec: 90.5, status: 503 },
          { retry_num: 3, t_sec: 390.6, status: 503 },
        ],
        answered_sec: null,
      },
      {
        at: 90,
        sent_sec: 90.02,
        responses: [{ retry_num: 0, t_sec: 90.02, status: 200 }],
        answered_sec: 93.27,
      },
    ]);
  });

  test("api_error_list: each error by seconds from the run's start, the route it hit with ids as :id, and its status", () => {
    const started = Date.parse("2026-12-13T09:00:00.000Z");
    const session = crypto.randomUUID();
    expect(
      apiErrorRow(
        new RequestError(
          "GET",
          `/v1/sessions/${session}/pending-requests?after=3`,
          503,
          "answered 503",
        ),
        started,
        started + 12_340,
      ),
    ).toEqual({
      t_sec: 12.34,
      route: "GET /v1/sessions/:id/pending-requests",
      status: 503,
    });
    expect(
      apiErrorRow(
        new RequestError("POST", "/fake/events", 500, "mock answered 500"),
        started,
        started + 2_000,
      ),
    ).toEqual({ t_sec: 2, route: "POST /fake/events", status: 500 });
    expect(
      apiErrorRow(new TypeError("fetch failed"), started, started - 500),
    ).toEqual({ t_sec: -0.5, route: null, status: null });
  });

  test("E2E_SLACK publishes the mock Slack on loopback only, and no product compose file does", async () => {
    const run = await readFile(join(root, "tests/e2e/run.sh"), "utf8");
    expect(run).toContain(
      "slack_files=(-f infra/compose.mock-slack.yml -f infra/compose.conversation-runtime.yml -f tests/e2e/compose.slack.yml)",
    );
    expect(run).toContain(
      'export E2E_SLACK_URL="http://127.0.0.1:$(dc port mock-slack 4020',
    );
    const overlay = await readFile(
      join(root, "tests/e2e/compose.slack.yml"),
      "utf8",
    );
    expect(overlay).toContain('- "127.0.0.1::4020"');
    const mockSlack = await readFile(
      join(root, "infra/compose.mock-slack.yml"),
      "utf8",
    );
    expect(mockSlack).not.toMatch(/^\s*ports:/m);
  });
});
