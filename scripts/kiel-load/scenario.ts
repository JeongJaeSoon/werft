/**
 * The scene file the load tool and the Architect's seat model both read
 * (reports/2026-12-05-seat-sim-scenarios.md, section 3): who arrives when,
 * how long their turns run, and how many slots the stack has. The real run
 * reads the same file; fields only the model can use (start_attached,
 * reattach, detach, long, crash_per_min, policies) are accepted and noted.
 */

export type Arrivals =
  | { type: "fixed"; at: number }
  | { type: "uniform"; from: number; to: number; count: number }
  | { type: "poisson"; from: number; to: number; rate_per_min: number }
  | {
      type: "burst";
      from: number;
      to?: number;
      every_sec?: number;
      count: number;
    }
  | { type: "ramp"; from: number; to: number; count: number };

export type TurnShape = { p50_sec: number; p90_sec: number; max_sec?: number };

export type OwnerSpec = {
  id: string;
  kind: "person" | "agent";
  /** Identical owners this entry stands for, named <id>-0, <id>-1, ... */
  count?: number;
  /** Sessions an owner opens at each of its arrivals. */
  sessions?: number;
  /** Another entry's id whose owner this entry's sessions belong to (S13: a batch and its chat). */
  same_owner_as?: string;
  start_attached?: boolean | number;
  arrivals?: Arrivals;
  turn: TurnShape;
  /** The session's next turn is always already in line. */
  continuous?: boolean;
  next_message?: { prob: number; delay_p50_sec: number };
  human_wait?: { prob: number; wait_p50_sec: number };
  long?: boolean;
  crash_per_min?: number;
};

export type Scenario = {
  id: string;
  description: string;
  slots: number;
  share_pct?: number;
  duration_sec: number;
  seed: number;
  owners: OwnerSpec[];
} & Record<string, unknown>;

/** One session the run opens: when, for whom, and how it behaves. */
export type Opening = {
  at: number;
  owner: string;
  ownerKind: "person" | "agent";
  continuous: boolean;
  turn: TurnShape;
  nextMessage: NonNullable<OwnerSpec["next_message"]> | null;
  humanWait: NonNullable<OwnerSpec["human_wait"]> | null;
};

const MODEL_ONLY = ["start_attached", "long", "crash_per_min"] as const;

function fail(path: string, why: string): never {
  throw new Error(`scenario ${path}: ${why}`);
}

function num(value: unknown, path: string, min = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    fail(path, `must be a number >= ${min}`);
  }
  return value;
}

function arrivalsOf(value: unknown, path: string): Arrivals {
  const a = (value ?? {}) as Record<string, unknown>;
  switch (a.type) {
    case "fixed":
      return { type: "fixed", at: num(a.at, `${path}.at`) };
    case "uniform":
    case "ramp":
      return {
        type: a.type,
        from: num(a.from, `${path}.from`),
        to: num(a.to, `${path}.to`, num(a.from, `${path}.from`)),
        count: num(a.count, `${path}.count`, 1),
      };
    case "poisson":
      return {
        type: "poisson",
        from: num(a.from, `${path}.from`),
        to: num(a.to, `${path}.to`, num(a.from, `${path}.from`)),
        rate_per_min: num(a.rate_per_min, `${path}.rate_per_min`),
      };
    case "burst":
      return {
        type: "burst",
        from: num(a.from, `${path}.from`),
        count: num(a.count, `${path}.count`, 1),
        ...(a.to === undefined ? {} : { to: num(a.to, `${path}.to`) }),
        ...(a.every_sec === undefined
          ? {}
          : { every_sec: num(a.every_sec, `${path}.every_sec`, 1) }),
      };
    default:
      return fail(
        `${path}.type`,
        "must be fixed, uniform, poisson, burst or ramp",
      );
  }
}

export function parseScenario(value: unknown): Scenario {
  const s = (value ?? {}) as Record<string, unknown>;
  if (typeof s.id !== "string" || s.id === "") fail("id", "must be a name");
  if (typeof s.description !== "string") fail("description", "must be text");
  num(s.slots, "slots", 1);
  num(s.duration_sec, "duration_sec", 1);
  num(s.seed, "seed");
  if (s.share_pct !== undefined) num(s.share_pct, "share_pct", 0);
  if (!Array.isArray(s.owners) || s.owners.length === 0) {
    fail("owners", "must list at least one owner");
  }
  const ids = new Set<string>();
  for (const [index, raw] of s.owners.entries()) {
    const path = `owners[${index}]`;
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || o.id === "")
      fail(`${path}.id`, "must be a name");
    if (ids.has(o.id)) fail(`${path}.id`, `${o.id} is listed twice`);
    ids.add(o.id);
    if (o.kind !== "person" && o.kind !== "agent") {
      fail(`${path}.kind`, "must be person or agent");
    }
    if (o.count !== undefined) num(o.count, `${path}.count`, 1);
    if (o.sessions !== undefined) num(o.sessions, `${path}.sessions`, 1);
    if (o.arrivals !== undefined) arrivalsOf(o.arrivals, `${path}.arrivals`);
    if (o.same_owner_as !== undefined) {
      const other = s.owners.find(
        (x) => (x as OwnerSpec)?.id === o.same_owner_as,
      ) as OwnerSpec | undefined;
      if (
        !other ||
        other.kind !== o.kind ||
        (other.count ?? 1) !== 1 ||
        (o.count ?? 1) !== 1
      ) {
        fail(
          `${path}.same_owner_as`,
          "must name another single owner of the same kind",
        );
      }
    }
    const turn = (o.turn ?? {}) as Record<string, unknown>;
    const p50 = num(turn.p50_sec, `${path}.turn.p50_sec`, 0.001);
    num(turn.p90_sec, `${path}.turn.p90_sec`, p50);
    if (turn.max_sec !== undefined)
      num(turn.max_sec, `${path}.turn.max_sec`, p50);
    for (const key of ["next_message", "human_wait"] as const) {
      const part = o[key] as Record<string, unknown> | undefined;
      if (part === undefined) continue;
      const prob = num(part.prob, `${path}.${key}.prob`);
      if (prob > 1) fail(`${path}.${key}.prob`, "must be at most 1");
      num(
        key === "next_message" ? part.delay_p50_sec : part.wait_p50_sec,
        `${path}.${key}.${key === "next_message" ? "delay_p50_sec" : "wait_p50_sec"}`,
      );
    }
  }
  return s as Scenario;
}

/** What the real run cannot do of a scene, one line each, for the result's notes. */
export function modelOnlyNotes(scenario: Scenario): string[] {
  const notes: string[] = [];
  for (const owner of scenario.owners) {
    for (const key of MODEL_ONLY) {
      if (owner[key] !== undefined) {
        notes.push(
          `owners.${owner.id}.${key} is the model's alone; the real run ignores it`,
        );
      }
    }
  }
  for (const key of ["reattach", "detach", "policies"]) {
    if (scenario[key] !== undefined) {
      notes.push(
        `${key} is the model's alone; the real run measures it or runs main as it is`,
      );
    }
  }
  return notes;
}

/** mulberry32: the scene's seed gives the same arrivals and turns each run. */
export function rngOf(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const Z90 = 1.2815515655446004;

function normal(random: () => number): number {
  return (
    Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
  );
}

/** A turn's length in seconds: log-normal on p50 and p90, cut at max_sec. */
export function turnSeconds(turn: TurnShape, random: () => number): number {
  const sigma =
    turn.p90_sec > turn.p50_sec
      ? Math.log(turn.p90_sec / turn.p50_sec) / Z90
      : 0;
  const drawn = turn.p50_sec * Math.exp(sigma * normal(random));
  return Math.min(drawn, turn.max_sec ?? Number.POSITIVE_INFINITY);
}

/** An exponential wait whose median is p50 (a person's next word, an answer). */
export function medianExp(p50: number, random: () => number): number {
  return (-Math.log(1 - random()) * p50) / Math.LN2;
}

export function arrivalTimes(
  a: Arrivals,
  until: number,
  random: () => number,
): number[] {
  const times: number[] = [];
  switch (a.type) {
    case "fixed":
      times.push(a.at);
      break;
    case "uniform":
      for (let i = 0; i < a.count; i += 1)
        times.push(a.from + (a.to - a.from) * random());
      break;
    case "ramp":
      // Density rising in a straight line from 0 at `from`: inverse CDF sqrt(u).
      for (let i = 0; i < a.count; i += 1) {
        times.push(a.from + (a.to - a.from) * Math.sqrt(random()));
      }
      break;
    case "poisson": {
      const perSec = a.rate_per_min / 60;
      if (perSec <= 0) break;
      for (let t = a.from + medianExp(Math.LN2 / perSec, random); t < a.to; ) {
        times.push(t);
        t += medianExp(Math.LN2 / perSec, random);
      }
      break;
    }
    case "burst": {
      const last = a.to ?? a.from;
      for (
        let t = a.from;
        t <= last;
        t += a.every_sec ?? Number.POSITIVE_INFINITY
      ) {
        for (let i = 0; i < a.count; i += 1) times.push(t);
      }
      break;
    }
  }
  return times.filter((t) => t < until).sort((x, y) => x - y);
}

/** Every session the run opens, in order of time, for a run of `until` seconds. */
export function openingsOf(scenario: Scenario, until: number): Opening[] {
  const random = rngOf(scenario.seed);
  const openings: Opening[] = [];
  for (const owner of scenario.owners) {
    const count = owner.count ?? 1;
    const names = Array.from({ length: count }, (_, i) =>
      count === 1 ? (owner.same_owner_as ?? owner.id) : `${owner.id}-${i}`,
    );
    const base = {
      ownerKind: owner.kind,
      continuous: owner.continuous ?? false,
      turn: owner.turn,
      nextMessage: owner.next_message ?? null,
      humanWait: owner.human_wait ?? null,
    };
    const times = arrivalTimes(
      owner.arrivals ?? { type: "fixed", at: 0 },
      until,
      random,
    );
    // An agent comes at every one of its arrivals; people take turns arriving.
    const visits =
      owner.kind === "agent"
        ? names.flatMap((name) => times.map((at) => ({ at, name })))
        : times.map((at, i) => ({ at, name: names[i % count] ?? owner.id }));
    for (const { at, name } of visits) {
      for (let s = 0; s < (owner.sessions ?? 1); s += 1) {
        openings.push({ ...base, at, owner: name });
      }
    }
  }
  return openings.sort((x, y) => x.at - y.at);
}

/** Model calls are kept short: a long turn is several tool calls apart. */
const MAX_CALL_SEC = 30;

/**
 * The scripted prompt (packages/testkit/src/scripted-messages.ts) whose
 * replies, delayed, add up to a turn of `seconds`: tool calls of `true`
 * spread the time so no one model call waits longer than MAX_CALL_SEC.
 * With `question`, the turn first asks a person and waits for the answer.
 */
export function scriptedTurn(seconds: number, question: boolean): string {
  const calls = Math.max(1, Math.ceil(seconds / MAX_CALL_SEC));
  const delayMs = Math.round((seconds * 1000) / calls);
  const steps: unknown[] = Array.from({ length: calls - 1 }, () => ({
    tool: "Bash",
    input: { command: "true", description: "load turn step" },
    delayMs,
  }));
  if (question) {
    steps.unshift({
      tool: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Go on?",
            header: "Load",
            options: [
              { label: "Yes", description: "go on" },
              { label: "No", description: "stop" },
            ],
            multiSelect: false,
          },
        ],
      },
    });
  }
  const spec = {
    id: `kiel-${crypto.randomUUID()}`,
    steps,
    final: "load turn done",
    finalDelayMs: delayMs,
  };
  return `GATE-SPEC ${JSON.stringify(spec)}`;
}
