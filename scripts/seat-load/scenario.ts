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
  /** The company scenes' group name (ask, fix, plong, long, bg, bglong). */
  tag?: string;
  /** One model call of this group: its uncached input and output tokens, and its order class. */
  model?: ModelCall;
  /** A continuous owner's whole job, in seconds of turns; it ends once done. */
  work?: {
    p50_sec: number;
    p90_sec?: number;
    min_sec?: number;
    max_sec?: number;
  };
};

export type ModelCall = { in_tok: number; out_tok: number; class: number };

/** The company scenes' conversation entrance (FORMAT.md "chat"). */
export type ChatSpec = {
  slots: number;
  channels: number;
  people: number;
  reserve?: boolean;
  requester_cap?: number | null;
  turn_calls?: number;
  warm_sec?: number;
  low_hold?: boolean;
  /** [t, person]: a person mentions the agent. */
  mentions: [number, number][];
  /** [t, channel]: a channel post that mentions no agent. */
  posts: [number, number][];
  /** [t, open]: a person's reply in a thread an agent is in. */
  replies: [number, number][];
};

/** The provider's per-minute ceilings (FORMAT.md "provider"); null leaves one open. */
export type ProviderSpec = {
  rpm: number | null;
  itpm: number | null;
  otpm: number | null;
  burst_sec?: number;
  order?: string;
};

export type Scenario = {
  id: string;
  description: string;
  slots: number;
  share_pct?: number;
  duration_sec: number;
  seed: number;
  window?: [number, number] | null;
  overflow?: number | null;
  people_demand_pct?: number;
  checks?: string[];
  sample_sec?: number;
  reattach?: { p50: number; p95?: number; sigma?: number };
  detach?: { p50: number; p95?: number; sigma?: number };
  /** With owners' `model`: a turn is a model call, then this many seconds of tools, again. */
  req_gap_sec?: number;
  chat?: ChatSpec;
  provider?: ProviderSpec;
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
  tag: string | null;
  model: ModelCall | null;
  work: NonNullable<OwnerSpec["work"]> | null;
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
    if (o.model !== undefined) {
      const m = o.model as Record<string, unknown>;
      num(m.in_tok, `${path}.model.in_tok`);
      num(m.out_tok, `${path}.model.out_tok`);
      if (![0, 1, 2].includes(m.class as number))
        fail(`${path}.model.class`, "must be 0, 1 or 2");
    }
    if (o.work !== undefined) {
      const w = o.work as Record<string, unknown>;
      const p50 = num(w.p50_sec, `${path}.work.p50_sec`, 0.001);
      if (w.p90_sec !== undefined) num(w.p90_sec, `${path}.work.p90_sec`, p50);
      if (w.max_sec !== undefined)
        num(
          w.max_sec,
          `${path}.work.max_sec`,
          num(w.min_sec ?? 0, `${path}.work.min_sec`),
        );
    }
  }
  if (s.req_gap_sec !== undefined) num(s.req_gap_sec, "req_gap_sec", 0.001);
  if (s.provider !== undefined) {
    const p = s.provider as Record<string, unknown>;
    for (const key of ["rpm", "itpm", "otpm"])
      if (p[key] !== null) num(p[key], `provider.${key}`, 1e-9);
    if (p.burst_sec !== undefined) num(p.burst_sec, "provider.burst_sec", 1e-9);
  }
  if (s.chat !== undefined) checkChat(s.chat);
  return s as Scenario;
}

function checkChat(value: unknown) {
  const c = (value ?? {}) as Record<string, unknown>;
  num(c.slots, "chat.slots", 1);
  const channels = num(c.channels, "chat.channels", 1);
  const people = num(c.people, "chat.people", 1);
  const pairs = (key: string, bound: number | null) => {
    const list = c[key];
    if (!Array.isArray(list)) fail(`chat.${key}`, "must be a list of [t, n]");
    for (const [i, item] of list.entries()) {
      if (!Array.isArray(item) || item.length !== 2)
        fail(`chat.${key}[${i}]`, "must be [t, n]");
      num(item[0], `chat.${key}[${i}][0]`);
      const n = num(item[1], `chat.${key}[${i}][1]`);
      if (bound !== null && (n >= bound || !Number.isInteger(n)))
        fail(`chat.${key}[${i}][1]`, `must be an index below ${bound}`);
    }
  };
  pairs("mentions", people);
  pairs("posts", channels);
  pairs("replies", null);
}

/** FAKE_MESSAGES_BUCKET for the scene's provider (packages/testkit/src/fakes/bucket.ts). */
export function bucketSpecOf(provider: ProviderSpec): string {
  const rate = (value: number | null) => (value === null ? "-" : String(value));
  return `${rate(provider.rpm)}:${rate(provider.itpm)}:${rate(provider.otpm)}:${provider.burst_sec ?? 60}`;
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
  for (const key of [
    "reserve",
    "park_lag_sec",
    "answer_lag_sec",
    "ask_counts_work",
    "low_hold",
    "guards",
    "yield_after_sec",
  ]) {
    if (scenario[key] !== undefined)
      notes.push(
        `${key} is the model's alone; the real run has the product's own behaviour`,
      );
  }
  const { chat, provider } = scenario;
  if (provider?.order !== undefined && provider.order !== "raw")
    notes.push(
      `provider.order ${provider.order} has no counterpart in the product: each engine retries its own 429 (raw)`,
    );
  if (chat?.reserve === true)
    notes.push(
      "chat.reserve is the model's alone: the product keeps no slots for mentions",
    );
  if (chat?.low_hold === true)
    notes.push(
      "chat.low_hold is the model's alone: the product has no such hold",
    );
  if (chat?.requester_cap !== undefined && chat.requester_cap !== null)
    notes.push(
      "chat.requester_cap is the model's alone: the product counts no calls per person",
    );
  if (chat !== undefined && chat.slots < CONVERSATION_CELLS_MIN)
    notes.push(
      `chat.slots ${chat.slots} is below the product's least conversation_cells: the run used ${CONVERSATION_CELLS_MIN}`,
    );
  return notes;
}

/** packages/contracts/src/api/installation-config.ts, conversation_cells. */
export const CONVERSATION_CELLS_MIN = 2;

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
      tag: spec.tag ?? null,
      model: spec.model ?? null,
      work: spec.work ?? null,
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
 * The scripted prompt (packages/testkit/src/fakes/scripted-messages.ts) whose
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
    steps.splice(
      Math.min(calls - 1, Math.floor(questionAt * calls)),
      0,
      QUESTION_STEP,
    );
  }
  const spec = {
    id: `seat-${crypto.randomUUID()}`,
    steps,
    final: "load turn done",
    finalDelayMs: delayMs,
  };
  return `GATE-SPEC ${JSON.stringify(spec)}`;
}

/** A continuous owner's job size: log-normal from p50 and p90, kept within min and max. */
export function workSeconds(
  work: NonNullable<Opening["work"]>,
  random: () => number,
): number {
  const sigma =
    work.p90_sec !== undefined && work.p90_sec > work.p50_sec
      ? Math.log(work.p90_sec / work.p50_sec) / Z90
      : 0;
  const drawn = work.p50_sec * Math.exp(sigma * normal(random));
  return Math.min(
    work.max_sec ?? Number.POSITIVE_INFINITY,
    Math.max(work.min_sec ?? 0, drawn),
  );
}

/**
 * A company scene's turn (FORMAT.md, owners[].model): a model call, then
 * `gapSec` of tool work (a Bash `sleep`), again, until the turn's `seconds`
 * are spent, and a last call that answers. Every call declares the group's
 * tokens and order class, which the fake model's bucket takes
 * (FAKE_MESSAGES_BUCKET). The model's own delay (FAKE_MESSAGES_LATENCY) comes
 * on top of each call. The id lets the run find the turn's calls in the fake
 * model's request log; `calls` is how many it makes, `sleepSec` the tool work
 * between two of them.
 */
export function companyTurn(
  seconds: number,
  questionAt: number | null,
  gapSec: number,
  model: ModelCall,
): { id: string; text: string; calls: number; sleepSec: number } {
  const tools = Math.max(0, Math.ceil(seconds / gapSec) - 1);
  const sleep = tools === 0 ? 0 : seconds / tools;
  const steps: unknown[] = Array.from({ length: tools }, () => ({
    tool: "Bash",
    input: {
      command: `sleep ${sleep.toFixed(1)}`,
      description: "load turn step",
    },
  }));
  if (questionAt !== null) {
    steps.splice(Math.floor(questionAt * (tools + 1)), 0, QUESTION_STEP);
  }
  const id = `seat-${crypto.randomUUID()}`;
  const spec = {
    id,
    steps,
    final: "load turn done",
    // A turn no longer than gapSec is the model's one call: the fake holds
    // that answer for the turn's length, so the slot is held as long and the
    // call count stays the model's. The request log stamps the call before.
    ...(tools === 0 ? { finalDelayMs: Math.round(seconds * 1000) } : {}),
    usage: { input_tokens: model.in_tok, output_tokens: model.out_tok },
    class: model.class,
  };
  return {
    id,
    text: `GATE-SPEC ${JSON.stringify(spec)}`,
    calls: steps.length + 1,
    sleepSec: sleep,
  };
}

const QUESTION_STEP = {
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
};
