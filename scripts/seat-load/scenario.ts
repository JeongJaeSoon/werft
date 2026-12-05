/**
 * The scene file the load tool and the Architect's seat model both read
 * (seat-scenario v1: the model's scenarios/FORMAT.md). The real run reads
 * the same file; fields only the model can use (reattach, detach, long,
 * crash_per_min, idle_sec, policies) are accepted and noted.
 */

export type Arrivals =
  | { type: "fixed"; at: number | number[]; every_sec?: number }
  | { type: "uniform"; from: number; to: number; seed?: number }
  | { type: "poisson"; from?: number; rate_per_min: number; seed?: number }
  | {
      type: "burst";
      from?: number;
      every_sec: number;
      count: number;
      spread_sec?: number;
      seed?: number;
    }
  | { type: "ramp"; from: number; to: number };

export type TurnShape = {
  p50_sec: number;
  p90_sec?: number;
  max_sec?: number;
  sigma?: number;
};

/** A wait drawn either log-normal around a median or uniform in a range. */
export type Spread =
  | { kind: "median"; p50: number }
  | { kind: "uniform"; min: number; max: number };

export type OwnerSpec = {
  id: string;
  kind: "person" | "agent";
  /** Owners this entry stands for, named <id><first_index + i>. */
  count?: number;
  first_index?: number;
  sessions?: number;
  /** true: all of each owner's sessions, or the first k, hold a slot at t=0. */
  start_attached?: boolean | number;
  arrivals?: Arrivals;
  turn: TurnShape;
  tail?: { prob: number; sec: number };
  continuous?: boolean;
  turns?: number;
  next_message?: {
    prob: number;
    delay_p50_sec?: number;
    delay_min_sec?: number;
    delay_max_sec?: number;
  };
  human_wait?: {
    prob: number;
    wait_p50_sec?: number;
    wait_min_sec?: number;
    wait_max_sec?: number;
  };
  long?: boolean;
  crash_per_min?: number;
  idle_sec?: number;
};

export type Scenario = {
  id: string;
  description: string;
  slots: number;
  share_pct?: number;
  duration_sec: number;
  seed: number;
  window?: [number, number] | null;
  timed_park?: boolean;
  overflow?: number | null;
  people_demand_pct?: number;
  checks?: string[];
  sample_sec?: number;
  reattach?: { p50: number; p95?: number; sigma?: number };
  detach?: { p50: number; p95?: number; sigma?: number };
  owners: OwnerSpec[];
} & Record<string, unknown>;

/** One session the run opens: when (or at once, holding a slot), for whom, and how it behaves. */
export type Opening = {
  /** Seconds from t0; null for a session that holds a slot before t0. */
  at: number | null;
  owner: string;
  ownerKind: "person" | "agent";
  /** The model's session kind: a person's chat, or anything that loops. */
  kind: "person" | "agent";
  continuous: boolean;
  turn: TurnShape;
  tail: { prob: number; sec: number } | null;
  turns: number;
  /** After the `turns` messages, another with this probability; every next one after this delay. */
  nextMessage: { prob: number; delay: Spread };
  humanWait: { prob: number; wait: Spread } | null;
};

const MODEL_ONLY = ["long", "crash_per_min", "idle_sec"] as const;

function fail(path: string, why: string): never {
  throw new Error(`scenario ${path}: ${why}`);
}

function num(value: unknown, path: string, min = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
    fail(path, `must be a number >= ${min}`);
  }
  return value;
}

function checkArrivals(value: unknown, path: string, sessions: number) {
  const a = (value ?? {}) as Record<string, unknown>;
  switch (a.type) {
    case "fixed":
      if (Array.isArray(a.at)) {
        if (a.at.length !== sessions)
          fail(
            `${path}.at`,
            `lists ${a.at.length} times for ${sessions} sessions`,
          );
        for (const [i, t] of a.at.entries()) num(t, `${path}.at[${i}]`);
      } else num(a.at ?? 0, `${path}.at`);
      if (a.every_sec !== undefined) num(a.every_sec, `${path}.every_sec`);
      return;
    case "uniform":
    case "ramp":
      num(a.to, `${path}.to`, num(a.from, `${path}.from`));
      return;
    case "poisson":
      num(a.rate_per_min, `${path}.rate_per_min`, 1e-9);
      if (a.from !== undefined) num(a.from, `${path}.from`);
      return;
    case "burst":
      num(a.every_sec, `${path}.every_sec`);
      num(a.count, `${path}.count`, 1);
      if (a.from !== undefined) num(a.from, `${path}.from`);
      if (a.spread_sec !== undefined) num(a.spread_sec, `${path}.spread_sec`);
      return;
    default:
      fail(`${path}.type`, "must be fixed, uniform, poisson, burst or ramp");
  }
}

function checkSpread(
  part: Record<string, unknown>,
  path: string,
  median: string,
  lo: string,
  hi: string,
) {
  const prob = num(part.prob, `${path}.prob`);
  if (prob > 1) fail(`${path}.prob`, "must be at most 1");
  if (part[median] !== undefined) num(part[median], `${path}.${median}`);
  else if (part[lo] !== undefined || part[hi] !== undefined)
    num(part[hi], `${path}.${hi}`, num(part[lo], `${path}.${lo}`));
}

export function parseScenario(value: unknown): Scenario {
  const s = (value ?? {}) as Record<string, unknown>;
  if (typeof s.id !== "string" || s.id === "") fail("id", "must be a name");
  if (typeof s.description !== "string") fail("description", "must be text");
  num(s.slots, "slots", 1);
  const duration = num(s.duration_sec, "duration_sec", 1);
  num(s.seed, "seed");
  if (s.share_pct !== undefined) num(s.share_pct, "share_pct", 0);
  if (s.window !== undefined && s.window !== null) {
    const w = s.window as unknown[];
    if (!Array.isArray(w) || w.length !== 2)
      fail("window", "must be [from, to]");
    num(w[1], "window[1]", num(w[0], "window[0]"));
    if ((w[1] as number) > duration) fail("window", "must end by duration_sec");
  }
  if (!Array.isArray(s.owners) || s.owners.length === 0) {
    fail("owners", "must list at least one owner");
  }
  const kinds = new Map<string, unknown>();
  for (const [index, raw] of s.owners.entries()) {
    const path = `owners[${index}]`;
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || o.id === "")
      fail(`${path}.id`, "must be a name");
    if (o.kind !== "person" && o.kind !== "agent") {
      fail(`${path}.kind`, "must be person or agent");
    }
    // The same id on two lines is one owner's other sessions (S13): same kind.
    if (o.count === undefined) {
      if (kinds.has(o.id) && kinds.get(o.id) !== o.kind)
        fail(`${path}.kind`, `${o.id} is listed as another kind before`);
      kinds.set(o.id, o.kind);
    }
    if (o.count !== undefined) num(o.count, `${path}.count`, 1);
    if (o.first_index !== undefined) num(o.first_index, `${path}.first_index`);
    const sessions =
      o.sessions === undefined ? 1 : num(o.sessions, `${path}.sessions`, 1);
    const attached =
      o.start_attached === true
        ? sessions
        : typeof o.start_attached === "number"
          ? num(o.start_attached, `${path}.start_attached`)
          : 0;
    if (attached > sessions)
      fail(`${path}.start_attached`, "is more than the owner's sessions");
    const arriving =
      ((o.count as number | undefined) ?? 1) * (sessions - attached);
    if (o.arrivals !== undefined)
      checkArrivals(o.arrivals, `${path}.arrivals`, arriving);
    if (o.turns !== undefined) num(o.turns, `${path}.turns`, 1);
    const turn = (o.turn ?? {}) as Record<string, unknown>;
    const p50 = num(turn.p50_sec, `${path}.turn.p50_sec`, 0.001);
    if (turn.p90_sec !== undefined)
      num(turn.p90_sec, `${path}.turn.p90_sec`, p50);
    if (turn.sigma !== undefined) num(turn.sigma, `${path}.turn.sigma`);
    if (turn.max_sec !== undefined)
      num(turn.max_sec, `${path}.turn.max_sec`, 0.001);
    if (o.tail !== undefined) {
      const t = o.tail as Record<string, unknown>;
      if (num(t.prob, `${path}.tail.prob`) > 1)
        fail(`${path}.tail.prob`, "must be at most 1");
      num(t.sec, `${path}.tail.sec`, 0.001);
    }
    if (o.next_message !== undefined)
      checkSpread(
        o.next_message as Record<string, unknown>,
        `${path}.next_message`,
        "delay_p50_sec",
        "delay_min_sec",
        "delay_max_sec",
      );
    if (o.human_wait !== undefined)
      checkSpread(
        o.human_wait as Record<string, unknown>,
        `${path}.human_wait`,
        "wait_p50_sec",
        "wait_min_sec",
        "wait_max_sec",
      );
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
  for (const key of ["reattach", "detach"]) {
    if (scenario[key] !== undefined) {
      notes.push(
        `${key} is the model's alone; the real run measures it (theta for G1 still uses the scene's)`,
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

export const Z90 = 1.2815515655446004;
export const Z95 = 1.6448536269514722;
/** The model's turn limit (max_turn_seconds) when a turn names no max_sec. */
export const TURN_LIMIT = 3600;

function normal(random: () => number): number {
  return (
    Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random())
  );
}

/** The model's sigma: the scene's, else from p90, else its kind's default. */
export function sigmaOf(turn: TurnShape, kind: "person" | "agent"): number {
  if (turn.sigma !== undefined) return turn.sigma;
  if (turn.p90_sec !== undefined)
    return turn.p90_sec > turn.p50_sec
      ? Math.log(turn.p90_sec / turn.p50_sec) / Z90
      : 0;
  return kind === "agent" ? 1.2 : 1.4;
}

/** A turn's length in seconds: log-normal, the tail's length at its rate, cut at max_sec. */
export function turnSeconds(o: Opening, random: () => number): number {
  const max = o.turn.max_sec ?? TURN_LIMIT;
  if (o.tail !== null && random() < o.tail.prob)
    return Math.min(o.tail.sec, max);
  const drawn =
    o.turn.p50_sec * Math.exp(sigmaOf(o.turn, o.ownerKind) * normal(random));
  return Math.min(drawn, max);
}

/** An exponential wait whose median is p50 (a person's next word, an answer). */
export function medianExp(p50: number, random: () => number): number {
  return (-Math.log(1 - random()) * p50) / Math.LN2;
}

export function spreadSeconds(spread: Spread, random: () => number): number {
  return spread.kind === "uniform"
    ? spread.min + (spread.max - spread.min) * random()
    : medianExp(spread.p50, random);
}

/** The model's arrival_times: n times for the n sessions that do not start attached. */
export function arrivalTimes(
  a: Arrivals | undefined,
  n: number,
  random: () => number,
): number[] {
  if (n === 0) return [];
  if (a === undefined) return Array.from({ length: n }, () => 0);
  switch (a.type) {
    case "fixed":
      if (Array.isArray(a.at)) return [...a.at];
      return Array.from(
        { length: n },
        (_, i) => (a.at as number) + (a.every_sec ?? 0) * i,
      );
    case "uniform":
      return Array.from(
        { length: n },
        () => a.from + (a.to - a.from) * random(),
      );
    case "poisson": {
      const out: number[] = [];
      let t = a.from ?? 0;
      for (let i = 0; i < n; i += 1) {
        t += (-Math.log(1 - random()) * 60) / a.rate_per_min;
        out.push(t);
      }
      return out;
    }
    case "burst":
      return Array.from(
        { length: n },
        (_, i) =>
          (a.from ?? 0) +
          Math.floor(i / a.count) * a.every_sec +
          (a.spread_sec ? a.spread_sec * random() : 0),
      );
    case "ramp":
      return Array.from(
        { length: n },
        (_, i) => a.from + (a.to - a.from) * Math.sqrt((i + 0.5) / n),
      );
  }
}

function spreadOf(
  part: Record<string, number | undefined>,
  median: string,
  lo: string,
  hi: string,
  fallback: Spread,
): Spread {
  const p50 = part[median];
  if (p50 !== undefined) return { kind: "median", p50 };
  if (part[lo] !== undefined || part[hi] !== undefined)
    return { kind: "uniform", min: part[lo] ?? 0, max: part[hi] ?? 0 };
  return fallback;
}

/**
 * Every session the run opens: the attached ones first (at null), then the
 * rest in order of time. Owners are named as the model names them, so the
 * same id on two lines is one owner; arrival times go to an entry's arriving
 * sessions in owner order, then session order, as the model hands them out.
 */
export function openingsOf(scenario: Scenario, until: number): Opening[] {
  const random = rngOf(scenario.seed);
  const openings: Opening[] = [];
  for (const spec of scenario.owners) {
    const first = spec.first_index ?? 0;
    const ids =
      spec.count === undefined
        ? [spec.id]
        : Array.from(
            { length: spec.count },
            (_, i) => `${spec.id}${first + i}`,
          );
    const per = spec.sessions ?? 1;
    const attached =
      spec.start_attached === true ? per : Number(spec.start_attached ?? 0);
    const continuous = spec.continuous ?? false;
    const personChat = spec.kind === "person" && !continuous;
    const nm = (spec.next_message ?? {
      prob: personChat ? 0.196 : 0,
    }) as Record<string, number | undefined>;
    const hw = spec.human_wait as
      | Record<string, number | undefined>
      | undefined;
    const base = {
      ownerKind: spec.kind,
      kind: personChat ? ("person" as const) : ("agent" as const),
      continuous,
      turn: spec.turn,
      tail: spec.tail ?? null,
      turns: spec.turns ?? 1,
      nextMessage: {
        prob: nm.prob ?? 0,
        delay: spreadOf(nm, "delay_p50_sec", "delay_min_sec", "delay_max_sec", {
          kind: "uniform",
          min: 5,
          max: 300,
        }),
      },
      humanWait: hw
        ? {
            prob: hw.prob ?? 0,
            wait: spreadOf(hw, "wait_p50_sec", "wait_min_sec", "wait_max_sec", {
              kind: "uniform",
              min: 60,
              max: 600,
            }),
          }
        : null,
    };
    const arrivalRandom =
      spec.arrivals &&
      "seed" in spec.arrivals &&
      spec.arrivals.seed !== undefined
        ? rngOf(spec.arrivals.seed)
        : random;
    const times = arrivalTimes(
      spec.arrivals,
      ids.length * (per - attached),
      arrivalRandom,
    );
    let k = 0;
    for (const owner of ids) {
      for (let j = 0; j < per; j += 1) {
        if (j < attached) openings.push({ ...base, at: null, owner });
        else {
          const at = times[k] ?? 0;
          k += 1;
          if (at < until) openings.push({ ...base, at, owner });
        }
      }
    }
  }
  return openings.sort(
    (x, y) =>
      (x.at ?? Number.NEGATIVE_INFINITY) - (y.at ?? Number.NEGATIVE_INFINITY),
  );
}

/** Model calls are kept short: a long turn is several tool calls apart. */
const MAX_CALL_SEC = 30;

/**
 * The scripted prompt (packages/testkit/src/scripted-messages.ts) whose
 * replies, delayed, add up to a turn of `seconds`: tool calls of `true`
 * spread the time so no one model call waits longer than MAX_CALL_SEC.
 * With `questionAt` (a fraction of the turn), the turn asks a person at
 * about that point and waits for the answer, as the model's ask does.
 */
export function scriptedTurn(
  seconds: number,
  questionAt: number | null,
): string {
  const calls = Math.max(1, Math.ceil(seconds / MAX_CALL_SEC));
  const delayMs = Math.round((seconds * 1000) / calls);
  const steps: unknown[] = Array.from({ length: calls - 1 }, () => ({
    tool: "Bash",
    input: { command: "true", description: "load turn step" },
    delayMs,
  }));
  if (questionAt !== null) {
    steps.splice(Math.min(calls - 1, Math.floor(questionAt * calls)), 0, {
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
    id: `seat-${crypto.randomUUID()}`,
    steps,
    final: "load turn done",
    finalDelayMs: delayMs,
  };
  return `GATE-SPEC ${JSON.stringify(spec)}`;
}
