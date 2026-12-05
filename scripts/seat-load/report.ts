/**
 * The result of one real run, in the shape seat_timeline.py writes for the
 * model (policies.<name>.samples[] / waits[] / never_served[]) with the
 * summary names of seat_sim.py's report, plus checks{} (G1-G8 of
 * reports/2026-12-05-seat-sim-scenarios.md) and source "real". Built after
 * the run from the turn and launch rows, so it is a pure function of them.
 */

/** Times are seconds from the run's start, on the database clock. */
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
  released: number | null;
};
export type SessionInfo = { owner: string; ownerKind: "person" | "agent" };

export type RunInput = {
  slots: number;
  sharePct: number;
  until: number;
  stepSec: number;
  sessions: Record<string, SessionInfo>;
  turns: TurnRow[];
  launches: LaunchRow[];
};

/** A sim session kind: people's sessions and the agents' "loop" sessions. */
type Kind = "person" | "loop";

export function pct(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return (
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ??
    null
  );
}

const round = (value: number | null, digits = 1) =>
  value === null ? null : Number(value.toFixed(digits));

function overlap(a: number, b: number, lo: number, hi: number): number {
  return Math.max(0, Math.min(b, hi) - Math.max(a, lo));
}

export function buildRun(input: RunInput) {
  const { slots, until, sessions } = input;
  const kindOf = (id: string): Kind =>
    sessions[id]?.ownerKind === "person" ? "person" : "loop";
  const launchesBy = new Map<string, LaunchRow[]>();
  for (const launch of input.launches) {
    const list = launchesBy.get(launch.session_id) ?? [];
    list.push(launch);
    launchesBy.set(launch.session_id, list);
  }
  for (const list of launchesBy.values())
    list.sort((a, b) => a.reserved - b.reserved);
  const holds = (id: string, t: number) =>
    (launchesBy.get(id) ?? []).some(
      (l) => l.reserved <= t && (l.released === null || l.released > t),
    );

  // A turn is ready once it is in line and the turn before it ended; it
  // waited for a slot only if its session held none when it became ready.
  type Ready = {
    session: string;
    kind: Kind;
    ready: number;
    started: number | null;
  };
  const ready: Ready[] = [];
  const turnsBy = new Map<string, TurnRow[]>();
  for (const turn of input.turns) {
    const list = turnsBy.get(turn.session_id) ?? [];
    list.push(turn);
    turnsBy.set(turn.session_id, list);
  }
  for (const [session, list] of turnsBy) {
    list.sort((a, b) => a.sequence - b.sequence);
    let previousEnd: number | null = Number.NEGATIVE_INFINITY;
    for (const turn of list) {
      if (previousEnd === null) break;
      const at = Math.max(turn.created, previousEnd);
      if (at < until && !holds(session, at)) {
        ready.push({
          session,
          kind: kindOf(session),
          ready: at,
          started: turn.started,
        });
      }
      previousEnd = turn.ended;
    }
  }
  const waits = ready
    .filter((r) => r.started !== null && r.started <= until)
    .map((r) => ({
      arrived: round(r.ready),
      wait: round((r.started ?? 0) - r.ready, 2),
      kind: r.kind,
    }));
  const neverServed = ready
    .filter((r) => r.started === null || r.started > until)
    .map((r) => ({ waited_at_least: round(until - r.ready), kind: r.kind }));

  // Slot time: attaching (reserved to the launch's first turn), running
  // (turns), idle (the rest of what the launch held), within [0, until].
  let attachS = 0;
  let runS = 0;
  let heldS = 0;
  let idleDetaches = 0;
  const reattach: { at: number; miss: boolean; out: number; kind: Kind }[] = [];
  for (const [session, list] of launchesBy) {
    const turns = turnsBy.get(session) ?? [];
    let previousLastEnd: number | null = null;
    let previousReleased: number | null = null;
    for (const launch of list) {
      const end = launch.released ?? until;
      heldS += overlap(launch.reserved, end, 0, until);
      const inside = turns.filter(
        (t) =>
          t.started !== null && t.started >= launch.reserved && t.started < end,
      );
      const first = inside[0]?.started ?? null;
      attachS += overlap(launch.reserved, first ?? end, 0, until);
      for (const t of inside)
        runS += overlap(t.started ?? 0, t.ended ?? until, 0, until);
      if (first !== null && previousLastEnd !== null && first <= until) {
        reattach.push({
          at: first,
          miss: first - previousLastEnd > 300,
          out: first - (previousReleased ?? previousLastEnd),
          kind: kindOf(session),
        });
      }
      const released = launch.released;
      if (released !== null && released <= until) {
        const waiting = ready.some(
          (r) =>
            r.session === session &&
            r.ready <= released &&
            (r.started ?? Infinity) > released,
        );
        if (!waiting) idleDetaches += 1;
      }
      const ends = inside
        .map((t) => t.ended)
        .filter((e): e is number => e !== null);
      if (ends.length > 0) previousLastEnd = Math.max(...ends);
      previousReleased = launch.released;
    }
  }

  const samples = [];
  for (let t = 0; t <= until + 1e-9; t += input.stepSec) {
    let used = 0;
    let peopleRunning = 0;
    const agents: Record<string, number> = {};
    for (const [session, list] of launchesBy) {
      const open = list.filter(
        (l) => l.reserved <= t && (l.released === null || l.released > t),
      ).length;
      if (open === 0) continue;
      used += open;
      const info = sessions[session];
      if (info?.ownerKind === "person") peopleRunning += open;
      else if (info) agents[info.owner] = (agents[info.owner] ?? 0) + open;
    }
    const waitingNow = ready.filter(
      (r) => r.ready <= t && (r.started === null || r.started > t),
    );
    const waitingPeople = waitingNow.filter((r) => r.kind === "person").length;
    samples.push({
      t: round(t),
      used,
      releasing: null,
      free: slots - used,
      waiting: waitingNow.length,
      waiting_people: waitingPeople,
      waiting_agent_sessions: waitingNow.length - waitingPeople,
      people_running: peopleRunning,
      agents_running: agents,
      handbacks: 0,
      yields: 0,
      bounces: 0,
      cache_miss: reattach.filter((r) => r.miss && r.at <= t).length,
    });
  }

  const slotS = slots * until;
  const agentTurns = input.turns.filter(
    (t) =>
      kindOf(t.session_id) === "loop" && t.ended !== null && t.ended <= until,
  ).length;
  const owners = new Map<
    string,
    { kind: SessionInfo["ownerKind"]; served: boolean }
  >();
  for (const r of ready) {
    const owner = sessions[r.session]?.owner ?? r.session;
    const entry = owners.get(owner) ?? {
      kind: sessions[r.session]?.ownerKind ?? "agent",
      served: false,
    };
    entry.served ||= r.started !== null && r.started <= until;
    owners.set(owner, entry);
  }
  const summary: Record<string, unknown> = {};
  for (const [kind, label] of [
    ["person", "people"],
    ["loop", "agent_sessions"],
  ] as const) {
    const w = waits.filter((x) => x.kind === kind).map((x) => x.wait ?? 0);
    const n = neverServed
      .filter((x) => x.kind === kind)
      .map((x) => x.waited_at_least ?? 0);
    if (w.length === 0 && n.length === 0) continue;
    summary[`${label}_served`] = w.length;
    summary[`${label}_never`] = n.length;
    if (n.length > 0)
      summary[`${label}_never_waited_at_least`] = Math.round(Math.min(...n));
    if (w.length > 0) {
      summary[`${label}_p50`] = round(pct(w, 0.5));
      summary[`${label}_p95`] = round(pct(w, 0.95));
      summary[`${label}_max`] = round(Math.max(...w));
    }
  }
  const loopOut = reattach.filter((r) => r.kind === "loop").map((r) => r.out);
  Object.assign(summary, {
    hand: 0,
    yield: 0,
    bounce: 0,
    idle_det: idleDetaches,
    reatt: reattach.length,
    miss: reattach.filter((r) => r.miss).length,
    "run%": round((100 * runS) / slotS, 2),
    "att%": round((100 * attachS) / slotS, 2),
    "idle%": round((100 * Math.max(0, heldS - attachS - runS)) / slotS, 2),
    agent_turns: agentTurns,
    out_p50: round(pct(loopOut, 0.5)),
    out_p95: round(pct(loopOut, 0.95)),
    wanting_owners: owners.size,
    starved_owners: [...owners.values()].filter((o) => !o.served).length,
    peak_demand_ratio: round(
      Math.max(0, ...samples.map((s) => (s.used + s.waiting) / slots)),
      2,
    ),
  });
  return { samples, waits, neverServed, summary, owners, launchesBy };
}

type Check = { value: number | null; pass: boolean | null; note: string };

/** G1-G8 for the FIFO main has today; G9 is the Architect's calibration. */
export function checksOf(
  run: ReturnType<typeof buildRun>,
  input: RunInput,
): Record<string, Check> {
  const s = run.summary as Record<string, number | null | undefined>;
  const share = Math.max(1, Math.floor((input.slots * input.sharePct) / 100));
  const overflow = s.peak_demand_ratio ?? 0;
  // Time-average slots of each owner who wanted work and stayed under its share.
  const held = new Map<string, number>();
  for (const [session, list] of run.launchesBy) {
    const owner = input.sessions[session]?.owner ?? session;
    const sum = list.reduce(
      (acc, l) =>
        acc + overlap(l.reserved, l.released ?? input.until, 0, input.until),
      0,
    );
    held.set(owner, (held.get(owner) ?? 0) + sum / input.until);
  }
  const under = [...run.owners.keys()]
    .map((o) => held.get(o) ?? 0)
    .filter((v) => v < share);
  const fairness =
    under.length < 2 ? null : Math.max(...under) / Math.min(...under);
  const peoplePeak = Math.max(
    0,
    ...run.samples.map(
      (x) => (x.people_running + x.waiting_people) / input.slots,
    ),
  );
  const reatt = s.reatt ?? 0;
  return {
    G1: {
      value: run.neverServed.length + (s.starved_owners ?? 0),
      pass: run.neverServed.length === 0 && s.starved_owners === 0,
      note: "never_served sessions + starved_owners; formula 1 needs a hold time, which FIFO has none of",
    },
    G2:
      peoplePeak <= 0.5 && s.people_p95 !== undefined
        ? {
            value: s.people_p95 ?? null,
            pass: (s.people_p95 ?? 0) <= 10,
            note: "people p95 (s), people demand <= 50% of slots",
          }
        : {
            value: s.people_max ?? null,
            pass: null,
            note: "no people, or people demand > 50% of slots: the bound is formula 1, undefined for FIFO",
          },
    G3: {
      value: s["att%"] ?? null,
      pass: (s["att%"] ?? 0) <= 3,
      note: "att% against the 0MB bound (3%)",
    },
    G4:
      overflow <= 3
        ? {
            value: reatt === 0 ? 0 : (100 * (s.miss ?? 0)) / reatt,
            pass: reatt === 0 || (s.miss ?? 0) / reatt <= 0.01,
            note: "% of reattaches past 5 min",
          }
        : { value: null, pass: null, note: "overflow > 3: no bound" },
    G5: { value: 0, pass: true, note: "FIFO hands nothing back, so no bounce" },
    G6: {
      value: 1,
      pass: true,
      note: "real-FIFO is the baseline the other policies are held to",
    },
    G7: {
      value: fairness === null ? null : round(fairness, 2),
      pass: fairness === null ? null : fairness <= 1.5,
      note:
        fairness === Number.POSITIVE_INFINITY
          ? `an owner under its share (${share}) held no slot at all: the ratio is unbounded`
          : `max/min time-average slots of owners under their share (${share})`,
    },
    G8:
      overflow < 1
        ? {
            value: 0,
            pass: true,
            note: "slots to spare: FIFO hands back and yields nothing",
          }
        : { value: null, pass: null, note: "overflow >= 1: G8 does not apply" },
  };
}
