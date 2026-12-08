import { expect, test } from "bun:test";
import { parseSessionId, type SessionId } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type OwnerFacts,
  ownerThreshold,
  planLaunches,
  type WaitingSession,
} from "./launch-order.ts";
import { returnsSlotAtTurnEnd } from "./turn-end-return.ts";
import { yieldsWanted } from "./yield.ts";

/**
 * The seat rules as a sequence of events, on the real `planLaunches`,
 * `returnsSlotAtTurnEnd` and `yieldsWanted`. Time is in ticks of one second.
 * Each tick: turns that ended ask to keep their slot and turns asked to
 * yield stop, free slots are filled from the line, running turns are judged
 * for a yield, and attached workers start their turns. An adversary picks
 * the length of every turn when it starts; the search goes through every
 * choice and returns the longest the watched session can be kept waiting,
 * or infinity when some choice keeps it out for good (a state comes round
 * again).
 */
type Scenario = {
  name: string;
  slots: number;
  /** The hold time, in ticks. */
  hold: number;
  /** The longest turn the adversary may pick, in ticks. */
  longestTurn: number;
  /** `loop`: another turn is queued whenever one ends. `once`: one turn. */
  sessions: Record<string, { owner: string; kind: "loop" | "once" }>;
  /** Sessions that hold a slot and run a turn at tick 0. */
  attached: string[];
  /** Sessions in line at tick 0, by the tick they joined it. */
  waiting: Record<string, number>;
  /** Owners that run nothing and are in line before the watched one. */
  ahead: number;
  /** The watched session waits behind its own owner's attached session. */
  sibling?: true;
  /**
   * Turns that ran this many ticks are judged for a yield; one asked stops
   * before its next tool, a tick later. Left out, no turn is asked.
   */
  yieldAfter?: number;
  /**
   * A session whose last turn ran this many ticks is long work, at its
   * turn's end and in line alike. Left out, all work is short.
   */
  longTurn?: number;
  /** The longest wait the search finds. */
  worst: number;
};

const WATCHED = "w";
const ATTACH_TICKS = 1;
/** A short session asks a turn to yield only once it waited past this. */
const ASK_AFTER_WAIT_TICKS = 1;
const CHAT = queueSourceKeySchema.parse("chat");
const T0 = Date.parse("2026-12-06T00:00:00Z");
const at = (tick: number) => new Date(T0 + tick * 1_000);

const loop = (owner: string) => ({ owner, kind: "loop" as const });
const once = (owner: string) => ({ owner, kind: "once" as const });

const SCENARIOS: Scenario[] = [
  {
    name: "two owners running few run turn after turn; a new owner comes",
    slots: 2,
    hold: 2,
    longestTurn: 3,
    sessions: { g1: loop("g1"), g2: loop("g2"), w: once("w") },
    attached: ["g1", "g2"],
    waiting: { w: 0 },
    ahead: 0,
    worst: 4,
  },
  {
    name: "two owners each with three older one-turn jobs in line; a new owner comes",
    slots: 2,
    hold: 2,
    longestTurn: 3,
    sessions: {
      a0: once("g1"),
      a1: once("g1"),
      a2: once("g1"),
      a3: once("g1"),
      b0: once("g2"),
      b1: once("g2"),
      b2: once("g2"),
      b3: once("g2"),
      w: once("w"),
    },
    attached: ["a0", "b0"],
    waiting: {
      a1: -999,
      a2: -998,
      a3: -997,
      b1: -999,
      b2: -998,
      b3: -997,
      w: 0,
    },
    ahead: 0,
    worst: 3,
  },
  {
    name: "two slots, three owners running turn after turn, then a new owner",
    slots: 2,
    hold: 2,
    longestTurn: 3,
    sessions: { g1: loop("g1"), g2: loop("g2"), g3: loop("g3"), w: once("w") },
    attached: ["g1", "g2"],
    waiting: { g3: -5, w: 0 },
    ahead: 1,
    worst: 4,
  },
  {
    name: "one owner: its attached session never runs out of turns, its second waits",
    slots: 1,
    hold: 2,
    longestTurn: 3,
    sessions: { g1: loop("g1"), w: once("g1") },
    attached: ["g1"],
    waiting: { w: 0 },
    ahead: 0,
    sibling: true,
    worst: 4,
  },
  {
    name: "an owner running many (two of two slots, many from one) and a new owner running fewer",
    slots: 2,
    hold: 4,
    longestTurn: 3,
    sessions: { g1: loop("g1"), g2: loop("g1"), w: once("w") },
    attached: ["g1", "g2"],
    waiting: { w: 0 },
    ahead: 0,
    worst: 3,
  },
  {
    name: "one slot, three owners running turn after turn, a new owner came last",
    slots: 1,
    hold: 2,
    longestTurn: 3,
    sessions: { g1: loop("g1"), g2: loop("g2"), g3: loop("g3"), w: once("w") },
    attached: ["g1"],
    waiting: { g2: -6, g3: -5, w: 0 },
    ahead: 2,
    worst: 12,
  },
  {
    name: "two owners running few, a longer hold time and longer turns",
    slots: 2,
    hold: 4,
    longestTurn: 4,
    sessions: { g1: loop("g1"), g2: loop("g2"), w: once("w") },
    attached: ["g1", "g2"],
    waiting: { w: 0 },
    ahead: 0,
    worst: 7,
  },
  {
    name: "one slot, an owner whose turns may run long past the yield time; a new owner comes",
    slots: 1,
    hold: 2,
    longestTurn: 9,
    yieldAfter: 3,
    sessions: { g1: loop("g1"), w: once("w") },
    attached: ["g1"],
    waiting: { w: 0 },
    ahead: 0,
    worst: 6,
  },
  {
    name: "two owners running few whose turns may run long past the yield time; a new owner comes",
    slots: 2,
    hold: 2,
    longestTurn: 6,
    yieldAfter: 3,
    sessions: { g1: loop("g1"), g2: loop("g2"), w: once("w") },
    attached: ["g1", "g2"],
    waiting: { w: 0 },
    ahead: 0,
    worst: 6,
  },
  {
    name: "one owner whose attached turn may run long past the yield time, its second waits: no yield within an owner",
    slots: 1,
    hold: 2,
    longestTurn: 6,
    yieldAfter: 3,
    sessions: { g1: loop("g1"), w: once("g1") },
    attached: ["g1"],
    waiting: { w: 0 },
    ahead: 0,
    sibling: true,
    worst: 7,
  },
  {
    name: "two slots: a session whose turns may run long, and an owner running one turn whose second session waits: a slot given back as long work goes to the short session, not back to the long one",
    slots: 2,
    hold: 2,
    longestTurn: 4,
    longTurn: 3,
    sessions: { g1: loop("g1"), g2: once("g2"), w: once("g2") },
    attached: ["g1", "g2"],
    waiting: { w: 0 },
    ahead: 0,
    sibling: true,
    worst: 4,
  },
];

type Slot = {
  name: string;
  phase: "attach" | "run";
  left: number;
  reservedAt: number;
  /** When the running turn started: the next one is queued since then. */
  turnStart: number;
  /** Asked to yield: the turn stops at the next tick. */
  asked: boolean;
};
type State = {
  tick: number;
  slots: Slot[];
  waiting: Map<string, number>;
  ownerReleased: Map<string, number>;
  sessionReleased: Map<string, number>;
  /** Sessions whose last turn ran `longTurn`. */
  ranLong: Set<string>;
};

function search(scenario: Scenario) {
  const ids = new Map<string, SessionId>();
  const names = new Map<string, string>();
  for (const name of Object.keys(scenario.sessions)) {
    const id = parseSessionId(crypto.randomUUID());
    ids.set(name, id);
    names.set(id, name);
  }
  const idOf = (name: string) => ids.get(name) as SessionId;
  const ownerOf = (name: string) =>
    queueOwnerKeySchema.parse(`agent:${scenario.sessions[name]?.owner}`);
  const problems: string[] = [];

  const clone = (state: State): State => ({
    tick: state.tick,
    slots: state.slots.map((slot) => ({ ...slot })),
    waiting: new Map(state.waiting),
    ownerReleased: new Map(state.ownerReleased),
    sessionReleased: new Map(state.sessionReleased),
    ranLong: new Set(state.ranLong),
  });

  // One reading of long work for a turn's end and for the line.
  const isLong = (state: State, name: string) => state.ranLong.has(name);
  const turnEnded = (state: State, slot: Slot) => {
    const ran = state.tick - slot.turnStart;
    if (scenario.longTurn !== undefined && ran >= scenario.longTurn) {
      state.ranLong.add(slot.name);
    } else state.ranLong.delete(slot.name);
  };

  const ownersOf = (state: State): OwnerFacts[] => {
    const owners = new Map<string, OwnerFacts>();
    for (const name of Object.keys(scenario.sessions)) {
      const owner = ownerOf(name);
      const released = state.ownerReleased.get(owner);
      owners.set(owner, {
        owner,
        running: state.slots.filter((s) => ownerOf(s.name) === owner).length,
        releasedAt: released === undefined ? null : at(released),
        lastSource: null,
      });
    }
    return [...owners.values()];
  };

  const waitingOf = (state: State): WaitingSession[] =>
    [...state.waiting].map(([name, since]) => {
      const released = state.sessionReleased.get(name);
      return {
        sessionId: idOf(name),
        owner: ownerOf(name),
        source: CHAT,
        since: at(since),
        releasedAt: released === undefined ? null : at(released),
        waitedMs: (state.tick - Math.max(since, released ?? since)) * 1_000,
        long: isLong(state, name),
      };
    });

  /** One tick. `lengths` are the adversary's turns, in the order they start. */
  function step(before: State, lengths: readonly number[] | null) {
    const state = clone(before);
    const { tick } = state;
    let starts = 0;
    const turn = () => {
      starts += 1;
      return lengths === null ? 1 : (lengths[starts - 1] as number);
    };
    const release = (slot: Slot) => {
      state.slots = state.slots.filter((s) => s.name !== slot.name);
      state.ownerReleased.set(ownerOf(slot.name), tick);
    };
    const gaveBack = new Set<string>();
    // A turn asked before another turn's end gave a slot back stops all
    // the same when its next tool comes before the next pass, which would
    // have let it off: one slot more than the line asked for comes back.
    const yielded = new Set<string>();
    // Slots whose session ran its one turn this tick: a session that gave
    // its slot back may take one of these, never the slot it gave.
    let finished = 0;
    const freeBefore = scenario.slots - state.slots.length;
    const othersWaiting = state.waiting.size;
    const ended = state.slots
      .filter((slot) => slot.phase === "run" && (slot.left <= 0 || slot.asked))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const slot of ended) {
      turnEnded(state, slot);
      if (slot.asked && slot.left > 0) {
        // Stopped before its next tool: the turn that carries on is in
        // line from now.
        release(slot);
        state.sessionReleased.set(slot.name, tick);
        state.waiting.set(slot.name, tick);
        yielded.add(slot.name);
        continue;
      }
      slot.asked = false;
      if (scenario.sessions[slot.name]?.kind === "once") {
        release(slot);
        finished += 1;
        continue;
      }
      const owners = ownersOf(state);
      const heldMs = (tick - slot.reservedAt) * 1_000;
      const holdMs = scenario.hold * 1_000;
      const handsBack = returnsSlotAtTurnEnd({
        slotLimit: scenario.slots,
        ownerSharePercent: 10,
        free: scenario.slots - state.slots.length,
        returning: 0,
        owners,
        waiting: waitingOf(state),
        session: {
          sessionId: idOf(slot.name),
          owner: ownerOf(slot.name),
          source: CHAT,
          long: isLong(state, slot.name),
        },
        heldMs,
        holdMs,
        now: at(tick),
        covered: true,
      });
      if (!handsBack) {
        slot.left = turn();
        slot.turnStart = tick;
        continue;
      }
      const mine =
        owners.find((o) => o.owner === ownerOf(slot.name))?.running ?? 0;
      if (heldMs < holdMs && mine <= ownerThreshold(scenario.slots)) {
        problems.push(
          `tick ${tick}: ${slot.name} gave its slot back running few before the hold time`,
        );
      }
      release(slot);
      state.sessionReleased.set(slot.name, tick);
      state.waiting.set(slot.name, slot.turnStart);
      gaveBack.add(slot.name);
    }
    if (yielded.size > othersWaiting) {
      problems.push(
        `tick ${tick}: ${yielded.size} turns yielded for ${othersWaiting} in line`,
      );
    }
    if (yielded.size === 0 && gaveBack.size + freeBefore > othersWaiting) {
      problems.push(
        `tick ${tick}: ${gaveBack.size} slots given back and ${freeBefore} free for ${othersWaiting} in line`,
      );
    }
    const { launches: planned } = planLaunches({
      seats: scenario.slots - state.slots.length,
      slotLimit: scenario.slots,
      owners: ownersOf(state),
      waiting: waitingOf(state),
    });
    let served = false;
    let takenBack = 0;
    for (const launch of planned) {
      const name = names.get(launch.sessionId) as string;
      if (yielded.size === 0 && gaveBack.has(name)) takenBack += 1;
      if (yielded.has(name) || takenBack > finished) {
        problems.push(`tick ${tick}: ${name} took back the slot it gave`);
      }
      state.waiting.delete(name);
      state.slots.push({
        name,
        phase: "attach",
        left: ATTACH_TICKS,
        reservedAt: tick,
        turnStart: tick,
        asked: false,
      });
      if (name === WATCHED) served = true;
    }
    if (scenario.yieldAfter !== undefined) {
      const running = state.slots.filter((slot) => slot.phase === "run");
      const verdict = yieldsWanted({
        enabled: true,
        afterMs: scenario.yieldAfter * 1_000,
        askAfterWaitMs: ASK_AFTER_WAIT_TICKS * 1_000,
        holdMs: scenario.hold * 1_000,
        slotLimit: scenario.slots,
        ownerSharePercent: 10,
        free: scenario.slots - state.slots.length,
        returning: 0,
        owners: ownersOf(state),
        waiting: waitingOf(state),
        turns: running.map((slot) => ({
          sessionId: idOf(slot.name),
          owner: ownerOf(slot.name),
          source: CHAT,
          ranMs: (tick - slot.turnStart) * 1_000,
          asked: slot.asked,
          requestedAt: at(slot.turnStart),
          yieldedRecently: false,
        })),
        perPassCap: scenario.slots,
        now: at(tick),
      });
      for (const slot of running) {
        if (verdict.ask.includes(idOf(slot.name))) slot.asked = true;
        if (verdict.withdraw.includes(idOf(slot.name))) slot.asked = false;
      }
      const asked = running.filter((slot) => slot.asked);
      if (asked.length > state.waiting.size) {
        problems.push(
          `tick ${tick}: ${asked.length} turns asked to yield for ${state.waiting.size} in line`,
        );
      }
      for (const slot of asked) {
        const others = [...state.waiting.keys()].filter(
          (name) => ownerOf(name) !== ownerOf(slot.name),
        );
        if (others.length === 0) {
          problems.push(
            `tick ${tick}: ${slot.name} asked to yield with no other owner in line`,
          );
        }
        if (tick - slot.turnStart <= scenario.yieldAfter) {
          problems.push(
            `tick ${tick}: ${slot.name} asked to yield under the yield time`,
          );
        }
      }
    }
    for (const slot of state.slots) {
      if (slot.phase === "attach" && slot.left === 0) {
        slot.phase = "run";
        slot.left = turn();
        slot.turnStart = tick;
      }
    }
    for (const slot of state.slots) slot.left -= 1;
    state.tick = tick + 1;
    return { state, served, starts };
  }

  /**
   * A state as everything after it reads it: the order of its times, and
   * how far each lies behind now up to the hold time, past which no rule
   * tells two times apart.
   */
  const keyOf = (state: State): string => {
    const stamps = [
      ...state.waiting.values(),
      ...state.ownerReleased.values(),
      ...state.sessionReleased.values(),
      ...state.slots.map((slot) => slot.turnStart),
    ];
    const order = [...new Set(stamps)].sort((a, b) => a - b);
    // A turn is asked once it ran past the yield time, and a session asks
    // once it waited past its own: a tick past each still tells.
    const horizon = Math.max(
      scenario.hold,
      (scenario.yieldAfter ?? -1) + 1,
      ASK_AFTER_WAIT_TICKS + 1,
    );
    const seen = (stamp: number) =>
      `${order.indexOf(stamp)}/${Math.min(state.tick - stamp, horizon)}`;
    const entries = (map: Map<string, number>) =>
      [...map]
        .map(([name, stamp]) => `${name}=${seen(stamp)}`)
        .sort()
        .join(",");
    return [
      state.slots
        .map((slot) =>
          [
            slot.name,
            slot.phase,
            slot.left,
            Math.min(state.tick - slot.reservedAt, scenario.hold),
            seen(slot.turnStart),
            slot.asked,
          ].join(":"),
        )
        .sort()
        .join(","),
      entries(state.waiting),
      entries(state.ownerReleased),
      entries(state.sessionReleased),
      [...state.ranLong].sort().join(","),
    ].join("|");
  };

  const choices = (count: number): number[][] => {
    let all: number[][] = [[]];
    for (let i = 0; i < count; i += 1) {
      all = all.flatMap((chosen) =>
        Array.from({ length: scenario.longestTurn }, (_, length) => [
          ...chosen,
          length + 1,
        ]),
      );
    }
    return all;
  };

  const memo = new Map<string, number>();
  const open = new Set<string>();
  const solve = (state: State): number => {
    const key = keyOf(state);
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (open.has(key)) return Number.POSITIVE_INFINITY;
    open.add(key);
    let worst = 0;
    for (const lengths of choices(step(state, null).starts)) {
      const next = step(state, lengths);
      worst = Math.max(worst, next.served ? 0 : 1 + solve(next.state));
      if (worst === Number.POSITIVE_INFINITY) break;
    }
    open.delete(key);
    memo.set(key, worst);
    return worst;
  };

  let worst = 0;
  for (const lengths of choices(scenario.attached.length)) {
    worst = Math.max(
      worst,
      solve({
        tick: 0,
        slots: scenario.attached.map((name, index) => ({
          name,
          phase: "run" as const,
          left: lengths[index] as number,
          reservedAt: 0,
          turnStart: -1,
          asked: false,
        })),
        waiting: new Map(Object.entries(scenario.waiting)),
        ownerReleased: new Map(),
        sessionReleased: new Map(),
        ranLong: new Set(),
      }),
    );
  }
  return { worst, states: memo.size, problems: [...new Set(problems)] };
}

/**
 * The longest an owner that runs nothing waits: every slot gives way once
 * in an attach, a hold time and one turn, and the owners ahead take theirs
 * first. Behind its own owner's session the hold time is waited out first.
 * A turn asked to yield for another owner runs the later of a tick past the
 * yield time and the hold time, and a tick more to its next tool; the
 * session's own wait before it asks runs meanwhile.
 */
function bound(scenario: Scenario): number {
  const turn =
    scenario.yieldAfter === undefined || scenario.sibling
      ? scenario.longestTurn
      : Math.min(
          scenario.longestTurn,
          Math.max(scenario.yieldAfter + 1, scenario.hold) + 1,
        );
  const round = ATTACH_TICKS + scenario.hold + turn;
  return scenario.sibling
    ? scenario.hold + round
    : Math.ceil((scenario.ahead + 1) / scenario.slots) * round;
}

test("an owner running nothing gets a slot within the bound whatever turn lengths the adversary picks", () => {
  for (const scenario of SCENARIOS) {
    const found = search(scenario);
    expect({ name: scenario.name, ...found, states: found.states > 0 }).toEqual(
      {
        name: scenario.name,
        worst: scenario.worst,
        states: true,
        problems: [],
      },
    );
    expect(found.worst, scenario.name).toBeLessThanOrEqual(bound(scenario));
  }
}, 60_000);

test("asking turns to yield shortens another owner's wait from the longest turn to the yield time, and never the wait behind its own owner", () => {
  for (const scenario of SCENARIOS) {
    if (scenario.yieldAfter === undefined) continue;
    const { yieldAfter: _, ...unasked } = scenario;
    const without = search(unasked).worst;
    if (scenario.sibling) expect(without, scenario.name).toBe(scenario.worst);
    else expect(without, scenario.name).toBeGreaterThan(scenario.worst);
  }
}, 60_000);
