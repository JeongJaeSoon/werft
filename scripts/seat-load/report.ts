/**
 * The result of one real run in the model's result shape (seat_sim2.py:
 * policies.<name>.samples[] / waits[] / never_served[] / metrics / extra /
 * checks / check_inputs), built after the run from the database's turn,
 * launch, attempt and question rows, so it is a pure function of them.
 * Waits, queue waits and pass lines mean what the model means by them:
 * a message's wait runs from the message to its turn's start, a queue wait
 * from wanting a slot to being given one.
 */
import type {
  Admission,
  Refusal,
} from "../../packages/testkit/src/fakes/bucket.ts";
import {
  type Opening,
  type Scenario,
  sigmaOf,
  TURN_LIMIT,
  Z90,
  Z95,
} from "./scenario.ts";

/** Times are seconds from t0, on the database clock. */
export type TurnRow = {
  session_id: string;
  sequence: number;
  created: number;
  started: number | null;
  ended: number | null;
};
export type LaunchRow = {
  session_id: string;
  reserved: number;
  /** The first attempt the launch's worker claimed: the end of attaching. */
  claimed: number | null;
  released: number | null;
  /** When the scheduler asked its idle worker to go for a waiting session (main's slot-pressure stop, the model's B2). */
  drain_requested: number | null;
};
export type RequestRow = {
  session_id: string;
  created: number;
  answered: number | null;
  settled: number | null;
  /** When the finalize of its turn parked it; main never writes settled_reason park for a park that took. */
  parked: number | null;
  reason: string | null;
};
export type SessionInfo = {
  owner: string;
  ownerKind: "person" | "agent";
  kind: "person" | "agent";
  continuous: boolean;
  attached: boolean;
  /** A company scene's owner group (FORMAT.md owners[].tag). */
  tag?: string | null;
};

export type RunInput = {
  scenario: Scenario;
  slots: number;
  until: number;
  window: [number, number];
  sampleSec: number;
  idleTimeoutSec: number;
  sessions: Record<string, SessionInfo>;
  /** Owners the model would average for G7: every line continuous, present from the window's start. */
  fairOwners: string[];
  turns: TurnRow[];
  launches: LaunchRow[];
  requests: RequestRow[];
};

// The model's constants (seat_sim2.py).
const PARK_AFTER = 300;
const CACHE_LIFE = 300;

/** The model's pct: the ceil(p·n)-th smallest. */
export function pct(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ??
    null
  );
}

const round = (value: number | null | undefined, digits = 1) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? (value ?? null)
    : Number(value.toFixed(digits));

function groupBy<T extends { session_id: string }>(rows: T[]) {
  const by = new Map<string, T[]>();
  for (const row of rows) {
    const list = by.get(row.session_id) ?? [];
    list.push(row);
    by.set(row.session_id, list);
  }
  return by;
}

/** A stretch a session wanted a slot and held none, up to the reservation that ended it. */
type QueueWait = {
  session: string;
  owner: string;
  kind: "person" | "agent";
  at: number;
  end: number | null;
  zero: boolean;
  m: number;
  q: number;
  k: number;
};

export function buildRun(input: RunInput) {
  const { slots, until, sessions } = input;
  const [lo, hi] = input.window;
  const clip = (a: number, b: number) =>
    Math.max(0, Math.min(b, hi) - Math.max(a, lo));
  const launchesBy = groupBy(input.launches);
  for (const list of launchesBy.values())
    list.sort((a, b) => a.reserved - b.reserved);
  const turnsBy = groupBy(input.turns);
  for (const list of turnsBy.values())
    list.sort((a, b) => a.sequence - b.sequence);
  const requestsBy = groupBy(input.requests);
  const heldAt = (id: string, t: number) =>
    (launchesBy.get(id) ?? []).filter(
      (l) => l.reserved <= t && (l.released === null || l.released > t),
    ).length;
  const ownerHeldAt = (owner: string, t: number) =>
    Object.entries(sessions)
      .filter(([, s]) => s.owner === owner)
      .reduce((n, [id]) => n + heldAt(id, t), 0);

  // ---- waits: each message to its turn's start (a loop: its first only)
  const waits: { arrived: number; wait: number; kind: string }[] = [];
  const neverServed: { waited_at_least: number; kind: string }[] = [];
  for (const [id, s] of Object.entries(sessions)) {
    const list = turnsBy.get(id) ?? [];
    let previousEnd = Number.NEGATIVE_INFINITY;
    for (const [index, turn] of list.entries()) {
      const ready = Math.max(turn.created, previousEnd);
      previousEnd = turn.ended ?? Number.POSITIVE_INFINITY;
      if (s.continuous && (index > 0 || s.attached)) continue;
      if (ready >= until) continue;
      if (turn.started !== null && turn.started <= until)
        waits.push({
          arrived: round(ready) ?? 0,
          wait: round(turn.started - ready) ?? 0,
          kind: s.kind,
        });
      else
        neverServed.push({
          waited_at_least: round(until - ready) ?? 0,
          kind: s.kind,
        });
    }
  }

  // ---- queue waits: a turn ready, or an answer back, while holding no slot
  const queue: QueueWait[] = [];
  for (const [id, s] of Object.entries(sessions)) {
    const points: number[] = [];
    let previousEnd = Number.NEGATIVE_INFINITY;
    for (const turn of turnsBy.get(id) ?? []) {
      points.push(Math.max(turn.created, previousEnd));
      previousEnd = turn.ended ?? Number.POSITIVE_INFINITY;
    }
    for (const r of requestsBy.get(id) ?? [])
      if (r.answered !== null && r.parked !== null) points.push(r.answered);
    const byEnd = new Map<number | null, number>();
    for (const at of points.sort((a, b) => a - b)) {
      if (at >= until || heldAt(id, at) > 0) continue;
      const next = (launchesBy.get(id) ?? []).find((l) => l.reserved >= at);
      const end = next && next.reserved <= until ? next.reserved : null;
      if (!byEnd.has(end)) byEnd.set(end, at);
    }
    for (const [end, at] of byEnd)
      queue.push({
        session: id,
        owner: s.owner,
        kind: s.kind,
        at,
        end,
        zero: false,
        m: 0,
        q: 0,
        k: 0,
      });
  }
  const inLine = (w: QueueWait, t: number) =>
    w.at <= t && (w.end === null || w.end > t);
  for (const w of queue) {
    w.k = ownerHeldAt(w.owner, w.at);
    w.zero = w.k === 0;
    w.q = queue.filter((x) => x.owner === w.owner && inLine(x, w.at)).length;
    const zeroOwners = new Set(
      queue
        .filter(
          (x) =>
            x.owner !== w.owner &&
            inLine(x, w.at) &&
            ownerHeldAt(x.owner, w.at) === 0,
        )
        .map((x) => x.owner),
    );
    w.m = zeroOwners.size;
  }

  // ---- slot time inside the window
  let attachS = 0;
  let releaseS = 0;
  let runS = 0;
  let askS = 0;
  let heldS = 0;
  let idleTimeouts = 0;
  let idleDetaches = 0;
  let b2LossS = 0;
  const reattach: { at: number; miss: boolean }[] = [];
  const outTimes: number[] = [];
  for (const [id, s] of Object.entries(sessions)) {
    const turns = turnsBy.get(id) ?? [];
    const requests = requestsBy.get(id) ?? [];
    // A question is slot time only while a turn waits on it: a parked one
    // waits with its turn ended and its slot given back.
    const asking: [number, number][] = [];
    for (const r of [...requests].sort((a, b) => a.created - b.created)) {
      const back = r.answered ?? r.settled ?? until;
      const last = asking.at(-1);
      if (last !== undefined && r.created <= last[1])
        last[1] = Math.max(last[1], back);
      else asking.push([r.created, back]);
    }
    for (const t of turns) {
      if (t.started === null) continue;
      const end = t.ended ?? until;
      runS += clip(t.started, end);
      for (const [from, to] of asking) {
        const waited = clip(Math.max(from, t.started), Math.min(to, end));
        askS += waited;
        runS -= waited;
      }
    }
    let lastEnd: number | null = null;
    let lastOut: number | null = null;
    // The model books a re-attach to why the session last let go.
    let afterB2 = false;
    for (const l of launchesBy.get(id) ?? []) {
      const end = l.released ?? until;
      heldS += clip(l.reserved, end);
      attachS += clip(l.reserved, l.claimed ?? end);
      if (afterB2) b2LossS += clip(l.reserved, l.claimed ?? end);
      afterB2 = false;
      if (l.claimed !== null && lastEnd !== null && l.claimed <= until) {
        reattach.push({
          at: l.claimed,
          miss: l.claimed - lastEnd > CACHE_LIFE,
        });
        if (s.continuous && lastOut !== null)
          outTimes.push(l.claimed - lastOut);
      }
      const ends = turns
        .filter(
          (t) => t.ended !== null && t.ended >= l.reserved && t.ended <= end,
        )
        .map((t) => t.ended as number);
      const park = requests.find(
        (r) => r.parked !== null && r.parked >= l.reserved && r.parked <= end,
      )?.parked;
      if (l.released !== null) {
        if (l.drain_requested !== null && park == null) {
          releaseS += clip(l.drain_requested, l.released);
          b2LossS += clip(l.drain_requested, l.released);
          if (l.drain_requested <= until) idleDetaches += 1;
          lastOut = l.drain_requested;
          afterB2 = true;
        } else if (park != null) {
          releaseS += clip(park, l.released);
          lastOut = park;
        } else if (ends.length > 0) {
          const last = Math.max(...ends);
          const going = last + input.idleTimeoutSec;
          if (l.released >= going) {
            releaseS += clip(going, l.released);
            if (l.released <= until) idleTimeouts += 1;
          }
          lastOut = Math.min(going, l.released);
        }
      }
      if (ends.length > 0) lastEnd = Math.max(...ends);
      else if (park != null) lastEnd = park;
    }
  }
  // A turn's waiting requests park together, at one time.
  const parkTimes = [
    ...new Map(
      input.requests.flatMap((r) =>
        r.parked === null ? [] : [[`${r.session_id} ${r.parked}`, r.parked]],
      ),
    ).values(),
  ];

  // ---- samples, in seat_timeline.py's names
  const agentOwners = [
    ...new Set(
      Object.values(sessions)
        .filter((s) => s.ownerKind === "agent")
        .map((s) => s.owner),
    ),
  ];
  const samples = [];
  const fairSum = new Map<string, number>();
  let fairN = 0;
  for (let t = 0; t <= until + 1e-9; t += input.sampleSec) {
    let used = 0;
    let peopleRunning = 0;
    const byOwner = new Map<string, number>();
    for (const [id, s] of Object.entries(sessions)) {
      const n = heldAt(id, t);
      if (n === 0) continue;
      used += n;
      if (s.ownerKind === "person") peopleRunning += n;
      byOwner.set(s.owner, (byOwner.get(s.owner) ?? 0) + n);
    }
    const waiting = queue.filter((w) => inLine(w, t));
    const waitingPeople = waiting.filter((w) => w.kind === "person").length;
    const row: Record<string, unknown> = {
      t: round(t),
      used,
      releasing: input.launches.filter(
        (l) =>
          l.drain_requested !== null &&
          l.drain_requested <= t &&
          (l.released === null || l.released > t),
      ).length,
      free: slots - used,
      waiting: waiting.length,
      waiting_people: waitingPeople,
      waiting_agent_sessions: waiting.length - waitingPeople,
      people_running: peopleRunning,
      agents_running_total: used - peopleRunning,
      long_running: 0,
      handbacks: 0,
      yields: 0,
      bounces: 0,
      cache_miss: reattach.filter((r) => r.miss && r.at <= t).length,
      crashes: 0,
      parks: parkTimes.filter((p) => p <= t).length,
    };
    if (agentOwners.length <= 100)
      row.agents_running = Object.fromEntries(
        agentOwners.map((o) => [o, byOwner.get(o) ?? 0]),
      );
    samples.push(row);
    if (lo <= t && t <= hi) {
      fairN += 1;
      for (const o of input.fairOwners)
        fairSum.set(o, (fairSum.get(o) ?? 0) + (byOwner.get(o) ?? 0));
    }
  }

  // ---- the model's metrics line
  const slotS = slots * (hi - lo);
  const metrics: Record<string, unknown> = {
    case: input.scenario.id,
    policy: "real-FIFO",
  };
  for (const [kind, label] of [
    ["person", "people"],
    ["agent", "agent_sessions"],
  ] as const) {
    const w = waits.filter((x) => x.kind === kind).map((x) => x.wait);
    const n = neverServed
      .filter((x) => x.kind === kind)
      .map((x) => x.waited_at_least);
    if (w.length === 0 && n.length === 0) continue;
    metrics[`${label}_served`] = w.length;
    metrics[`${label}_never`] = n.length;
    if (n.length > 0)
      metrics[`${label}_never_waited_at_least`] = Math.round(Math.min(...n));
    if (w.length > 0) {
      metrics[`${label}_p50`] = round(pct(w, 0.5));
      metrics[`${label}_p95`] = round(pct(w, 0.95));
      metrics[`${label}_max`] = round(Math.max(...w));
    }
  }
  const agentTurns = input.turns.filter(
    (t) =>
      sessions[t.session_id]?.kind === "agent" &&
      t.ended !== null &&
      t.ended >= lo &&
      t.ended <= hi,
  ).length;
  Object.assign(metrics, {
    hand: 0,
    yield: 0,
    bounce: 0,
    idle_det: idleDetaches,
    reatt: reattach.length,
    miss: reattach.filter((r) => r.miss).length,
    "run%": round((100 * runS) / slotS, 2),
    "att%": round((100 * (attachS + releaseS)) / slotS, 2),
    agent_turns: agentTurns,
    out_p50: round(pct(outTimes, 0.5)),
    out_p95: round(pct(outTimes, 0.95)),
  });
  const extra = {
    crashes: 0,
    parks: parkTimes.length,
    pressure_parks: 0,
    pushed_returns: 0,
    pushed_miss: 0,
    idle_timeouts: idleTimeouts,
    "attach%": round((100 * attachS) / slotS, 3),
    "release%": round((100 * releaseS) / slotS, 3),
    "ask%": round((100 * askS) / slotS, 3),
    "idle%": round(
      (100 * Math.max(0, heldS - attachS - releaseS - runS - askS)) / slotS,
      3,
    ),
    "held%": round((100 * heldS) / slotS, 3),
    "b2_loss%": round((100 * b2LossS) / slotS, 3),
  };
  const fair = [...fairSum.entries()].map(([o, v]) => [o, v / fairN] as const);
  return {
    samples,
    waits,
    neverServed,
    queue,
    metrics,
    extra,
    fair,
    runPct: (100 * runS) / slotS,
  };
}

function lognormP(
  p50: number,
  p95: number | undefined,
  sigma: number | undefined,
  z: number,
) {
  const s =
    sigma ?? (p95 !== undefined && p95 > p50 ? Math.log(p95 / p50) / Z95 : 0);
  return p50 * Math.exp(s * z);
}

/** a + Q + R + d of formula 1 (the model's theta), Q = 0 for FIFO. */
export function thetaOf(scenario: Scenario, openings: Opening[]) {
  const ra = scenario.reattach ?? { p50: 2.95, p95: 4.9 };
  const rd = scenario.detach ?? { p50: 0.39, p95: 0.96 };
  const a = lognormP(ra.p50, ra.p95, ra.sigma, Z95);
  const d = lognormP(rd.p50, rd.p95, rd.sigma, Z95);
  let r = Math.max(
    ...scenario.owners.map((o) =>
      Math.min(
        o.turn.p50_sec * Math.exp(sigmaOf(o.turn, o.kind) * Z90),
        o.turn.max_sec ?? TURN_LIMIT,
      ),
    ),
  );
  if (openings.some((o) => o.humanWait !== null)) r += PARK_AFTER;
  return {
    theta: a + r + d,
    parts: { a: round(a, 2), d: round(d, 2), R: round(r, 1), Q: 0 },
  };
}

type Cell = {
  value: number | null;
  pass: boolean | null;
  applies: boolean;
  note?: string;
};

/** raw_checks + finish_checks of the model, for FIFO (Q = 0, nothing handed back). */
export function checksOf(
  run: ReturnType<typeof buildRun>,
  input: RunInput,
  openings: Opening[],
) {
  const sc = input.scenario;
  const { theta, parts } = thetaOf(sc, openings);
  const N = input.slots;
  const C = Math.max(1, Math.floor((N * (sc.share_pct ?? 10)) / 100));
  const bound = (w: QueueWait) =>
    w.zero
      ? Math.ceil((w.m + 1) / N) * theta
      : Math.ceil(w.q / Math.max(w.k, 1)) * theta;
  let overServed = 0;
  let overUnserved = 0;
  let worst = 0;
  let pOver = 0;
  for (const w of run.queue) {
    const waited = (w.end ?? input.until) - w.at;
    const b = bound(w);
    if (b > 0) worst = Math.max(worst, waited / b);
    const bad = waited > b;
    const served = w.end !== null;
    if (served && w.zero && bad) overServed += 1;
    if (!served && bad) overUnserved += 1;
    if (w.kind === "person" && bad && (w.zero || !served)) pOver += 1;
  }
  const pw = run.waits.filter((x) => x.kind === "person").map((x) => x.wait);
  const pn = run.neverServed
    .filter((x) => x.kind === "person")
    .map((x) => x.waited_at_least);
  const under = run.fair.map(([, v]) => v).filter((v) => v < C);
  let g7: number | null = null;
  let g7Mid: number | null = null;
  if (under.length >= 2) {
    const min = Math.min(...under);
    g7 = min <= 0 ? Number.POSITIVE_INFINITY : Math.max(...under) / min;
    const p10 = pct(under, 0.1) ?? 0;
    g7Mid = p10 <= 0 ? Number.POSITIVE_INFINITY : (pct(under, 0.9) ?? 0) / p10;
  }
  const raw = {
    theta: round(theta),
    theta_parts: parts,
    g1_served_over: overServed,
    g1_unserved_over: overUnserved,
    g1_worst_ratio: round(worst, 3),
    g1_queue_waits: run.queue.length,
    g2_p95: pw.length + pn.length > 0 ? round(pct([...pw, ...pn], 0.95)) : null,
    g2_max: pw.length + pn.length > 0 ? round(Math.max(...pw, ...pn)) : null,
    g2_over_bound: pOver + pn.filter((w) => w > theta).length,
    g3_loss_pct: run.metrics["att%"],
    g3a_pct: 0,
    g3b_pct: run.extra["b2_loss%"],
    run_pct: round(run.runPct, 3),
    g4_returns: 0,
    g4_miss: 0,
    g5_out: 0,
    g5_bounce: 0,
    g6_agent_turns: run.metrics.agent_turns,
    g7_ratio: g7 === null ? null : Number.isFinite(g7) ? round(g7, 3) : "inf",
    g7_owners: under.length,
    g7_p90_p10:
      g7Mid === null ? null : Number.isFinite(g7Mid) ? round(g7Mid, 3) : "inf",
    g7_time_average: Object.fromEntries(
      run.fair.map(([o, v]) => [o, round(v, 3)]),
    ),
    g8_moves: run.metrics.idle_det as number,
  };

  const scope = new Set(sc.checks ?? ["G1", "G3", "G5", "G6"]);
  if (scope.has("G3")) scope.add("G3a");
  const ov = sc.overflow ?? null;
  const checks: Record<string, Cell | null> = {};
  const put = (
    g: string,
    value: number | null,
    ok: boolean | null,
    note: string,
    applies = true,
  ) => {
    const on = applies && scope.has(g);
    checks[g] = { value, pass: on ? ok : null, applies: on, note };
  };
  const g1 = overServed + overUnserved;
  put(
    "G1",
    g1,
    g1 === 0,
    `over formula 1/2: served ${overServed}, never served ${overUnserved}; worst wait/bound ${raw.g1_worst_ratio}; theta ${raw.theta} s`,
  );
  const pd = sc.people_demand_pct ?? 0;
  if (raw.g2_p95 === null) put("G2", null, null, "no people", false);
  else if (pd <= 50)
    put("G2", raw.g2_p95, raw.g2_p95 <= 10, "people p95 (s), limit 10");
  else
    put(
      "G2",
      raw.g2_max,
      raw.g2_over_bound === 0,
      `people max (s); ${raw.g2_over_bound} waits over formula 1`,
    );
  const p50 = sc.reattach?.p50 ?? 2.95;
  const lim = p50 <= 3 ? 3 : p50 <= 6 ? 5 : 8;
  put(
    "G3a",
    0,
    true,
    `attach+detach after hand-backs and yields, limit ${lim}%: main hands back and yields nothing; all attach+detach (${run.metrics["att%"]}%) is first attaches, slot-pressure stops, idle timeouts and parks`,
  );
  put(
    "G3b",
    raw.g3b_pct,
    null,
    "B2 idle detach and its re-attach (shown only): main's slot-pressure stop of the worker idle longest",
    false,
  );
  if (ov !== null && ov <= 3)
    put(
      "G4",
      0,
      true,
      "0 of 0 returns past 5 min (%): main pushes nothing out",
    );
  else put("G4", null, null, "overflow above 3", false);
  put("G5", 0, true, "0 of 0 hand-backs and yields (%)");
  put(
    "G6",
    round(run.runPct, 3),
    null,
    "FIFO is shown, not a reference (it starves)",
    false,
  );
  if (g7Mid === null)
    put("G7", null, null, "fewer than two owners under share", false);
  else
    put(
      "G7",
      Number.isFinite(g7Mid) ? round(g7Mid, 3) : null,
      Number.isFinite(g7Mid) && g7Mid <= 2,
      `p90/p10 time-average slots, ${under.length} owners under share; max/min ${raw.g7_ratio}${Number.isFinite(g7Mid) ? "" : "; an owner under share held no slot (ratio unbounded)"}`,
      ov === null || ov <= 3,
    );
  if (ov !== null && ov < 1)
    put(
      "G8",
      raw.g8_moves,
      raw.g8_moves === 0,
      "hand-backs, yields, B2 detaches (main's slot-pressure stops), parks under pressure",
    );
  else put("G8", null, null, "overflow 1 or more", false);
  checks.G9 = null;
  return { checks, raw };
}

/**
 * Every company turn the run sent, by its spec id: its owner and group, the
 * scene's length for it, how many model calls it makes with `sleepSec` of
 * tools between two, and whether a person's answer comes in the middle.
 */
export type Planned = Map<
  string,
  {
    tag: string | null;
    seconds: number;
    owner: string;
    calls: number;
    sleepSec: number;
    asked: boolean;
  }
>;

/** One entry of `Planned`: the opening that sends the turn, and the turn `companyTurn` made. */
export function plannedTurn(
  opening: { tag: string | null; owner: string },
  seconds: number,
  turn: { calls: number; sleepSec: number },
  asked: boolean,
): NonNullable<ReturnType<Planned["get"]>> {
  return {
    tag: opening.tag,
    seconds,
    owner: opening.owner,
    calls: turn.calls,
    sleepSec: turn.sleepSec,
    asked,
  };
}

/** A turn row with the spec id its message carries and how it ended (turns.status, terminal_reason). */
export type OutcomeRow = {
  spec_id: string;
  session_id: string;
  sequence: number;
  status: string;
  reason: string | null;
  started: number | null;
  ended: number | null;
};

/**
 * Each company turn's end: whether it completed, the product's reason when
 * not (api_error and the like), and the seconds it ran next to the scene's.
 * A turn still queued or running when the run read it has no ran_sec.
 */
export function turnResults(rows: OutcomeRow[], planned: Planned) {
  return rows.flatMap((row) => {
    const plan = planned.get(row.spec_id);
    if (plan === undefined) return [];
    return [
      {
        spec_id: row.spec_id,
        tag: plan.tag,
        session_id: row.session_id,
        sequence: row.sequence,
        planned_sec: round(plan.seconds, 2),
        status: row.status,
        succeeded: row.status === "completed",
        reason: row.reason,
        ran_sec:
          row.started === null || row.ended === null
            ? null
            : round(row.ended - row.started, 2),
      },
    ];
  });
}

/** A request of the run that failed: what it asked, and the status it got (null: no answer). */
export class RequestError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number | null,
    message: string,
  ) {
    super(message);
  }
}

const ID_IN_PATH =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * One error of the run by seconds from its start, with the route it hit (ids
 * as `:id`, no query) and the status; both null when the error names no request.
 */
export function apiErrorRow(error: unknown, startedMs: number, atMs: number) {
  const known = error instanceof RequestError;
  return {
    t_sec: round((atMs - startedMs) / 1000, 2),
    route: known
      ? `${error.method} ${(error.path.split("?")[0] ?? "").replace(ID_IN_PATH, ":id")}`
      : null,
    status: known ? error.status : null,
  };
}

/**
 * The fake model's refusals (its /refused log) as seconds from the run's
 * start, with the order class split as the scenes split it: class 0 is work
 * a person waits on, the rest is not. `missed` counts refusals the log let
 * go before the run read them.
 */
export function refusedRequests(
  refusals: Refusal[],
  startedMs: number,
  planned: Planned,
) {
  return numberedRequests(refusals, startedMs, planned, () => ({}));
}

/** The fake model's admitted requests (its /admitted log), as refused_requests, with the tokens each took. */
export function admittedRequests(
  admissions: Admission[],
  startedMs: number,
  planned: Planned,
) {
  return numberedRequests(admissions, startedMs, planned, (a) => ({
    input_tokens: a.input_tokens,
    output_tokens: a.output_tokens,
  }));
}

/** The fake model's own delay per reply in seconds: a fixed one, or a log-normal one's median; 0 for none. */
export function fakeDelaySec(spec: string | undefined): number {
  const [kind, first] = (spec ?? "").trim().split(":");
  const ms = Number(first);
  return (kind === "fixed" || kind === "lognormal") && Number.isFinite(ms)
    ? ms / 1000
    : 0;
}

export type LineWaitInput = {
  /** The fake model's own delay per reply, in seconds (fakeDelaySec). */
  delaySec: number;
  startedMs: number;
  window: [number, number];
};

type CallWaits = {
  calls: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
};

function callWaits(waits: number[]): CallWaits {
  return {
    calls: waits.length,
    p50: round(pct(waits, 0.5), 2),
    p95: round(pct(waits, 0.95), 2),
    max: round(waits.length === 0 ? null : Math.max(...waits), 2),
  };
}

/**
 * How long each agent's model calls stood in the provider's line, read from
 * the requests the fake let through. A company turn is a call, `sleepSec` of
 * tools, a call again, so a later call is let through once the line sends it:
 * the time from the call before it to its admission, less the tools and the
 * fake's own delay, is what it waited. A turn's first call is left out: it
 * also waits for the turn to start (`started_to_model` has that). A turn with
 * a question, or more admissions than calls (a retry), says nothing and counts
 * in `skipped_turns`. Only calls admitted inside `window` count. The delay is
 * a median, so a wait is cut at 0; an agent is told by its owner name, and a
 * group (the flooding agent against the rest) by its tag.
 */
export function lineWaits(
  admissions: Admission[],
  planned: Planned,
  { delaySec, startedMs, window }: LineWaitInput,
) {
  const turns = new Map<string, Admission[]>();
  for (const a of [...admissions].sort((x, y) => x.n - y.n)) {
    if (a.spec_id === null || !planned.has(a.spec_id)) continue;
    const list = turns.get(a.spec_id) ?? [];
    list.push(a);
    turns.set(a.spec_id, list);
  }
  const byAgent = new Map<string, { tag: string | null; waits: number[] }>();
  let skipped = 0;
  for (const [id, list] of turns) {
    const plan = planned.get(id);
    if (plan === undefined) continue;
    if (plan.asked || list.length > plan.calls) {
      skipped += 1;
      continue;
    }
    const agent = byAgent.get(plan.owner) ?? { tag: plan.tag, waits: [] };
    byAgent.set(plan.owner, agent);
    for (const [index, call] of list.entries()) {
      const before = list[index - 1];
      const at = (Date.parse(call.at) - startedMs) / 1000;
      if (before === undefined || at < window[0] || at > window[1]) continue;
      const gap = (Date.parse(call.at) - Date.parse(before.at)) / 1000;
      agent.waits.push(Math.max(0, gap - plan.sleepSec - delaySec));
    }
  }
  const byTag = new Map<string, { agents: number; waits: number[] }>();
  for (const { tag, waits } of byAgent.values()) {
    const group = byTag.get(tag ?? "none") ?? { agents: 0, waits: [] };
    byTag.set(tag ?? "none", {
      agents: group.agents + 1,
      waits: [...group.waits, ...waits],
    });
  }
  return {
    fake_delay_sec: round(delaySec, 3),
    window,
    skipped_turns: skipped,
    by_agent: Object.fromEntries(
      [...byAgent].map(([owner, { tag, waits }]) => [
        owner,
        { tag, ...callWaits(waits) },
      ]),
    ),
    by_tag: Object.fromEntries(
      [...byTag].map(([tag, { agents, waits }]) => [
        tag,
        { agents, ...callWaits(waits) },
      ]),
    ),
  };
}

function numberedRequests<T extends Refusal, M extends object>(
  rows: T[],
  startedMs: number,
  planned: Planned,
  more: (row: T) => M,
) {
  const sorted = [...rows].sort((a, b) => a.n - b.n);
  const last = sorted.at(-1)?.n ?? 0;
  return {
    missed: last - sorted.length,
    requests: sorted.map((r) => ({
      t_sec: round((Date.parse(r.at) - startedMs) / 1000, 2),
      class: r.class,
      person_waits: r.class === 0,
      spec_id: r.spec_id,
      tag: r.spec_id === null ? null : (planned.get(r.spec_id)?.tag ?? null),
      ...more(r),
    })),
  };
}
