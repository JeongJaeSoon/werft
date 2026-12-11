import { describe, expect, test } from "bun:test";
import { parseSessionId, type SessionId } from "@werft-ai/contracts";
import {
  type QueueOwnerKey,
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type OwnerFacts,
  type PlannedLaunch,
  planLaunches,
  SEAT_RULES,
  type WaitingSession,
} from "./launch-order.ts";
import {
  type RunningTurn,
  yieldsWanted as verdictOf,
  type YieldFacts,
  type YieldVerdict,
} from "./yield.ts";

/** Who is asked and who is let off; who takes the slots is read apart. */
const yieldsWanted = (facts: YieldFacts) => {
  const { ask, withdraw } = verdictOf(facts);
  return { ask, withdraw };
};

const T0 = Date.parse("2026-12-06T00:00:00Z");
const NOW_S = 100_000;
const at = (seconds: number) => new Date(T0 + seconds * 1_000);
const HOLD_MS = SEAT_RULES.slotHoldSec * 1_000;
/** Long work's turn time: a turn is asked only once it ran past it. */
const AFTER_MS = SEAT_RULES.longTurnSec * 1_000;
/** A second past it: the least a turn the tests ask has run. */
const AFTER_S = SEAT_RULES.longTurnSec + 1;
/** Ten slots at the default share: one slot is an owner's share. */
const SLOTS = 100 / SEAT_RULES.ownerSharePercent;
const owner = (key: string) => queueOwnerKeySchema.parse(key);
const CHAT = queueSourceKeySchema.parse("chat");

const runs = (
  who: string,
  running: number,
  releasedS?: number,
): OwnerFacts => ({
  owner: owner(who),
  running,
  releasedAt: releasedS === undefined ? null : at(releasedS),
  lastSource: null,
});

/** A session waiting since `waitedS` seconds before now. */
const waits = (who: string, waitedS: number, long = false): WaitingSession => ({
  sessionId: parseSessionId(crypto.randomUUID()),
  owner: owner(who),
  source: CHAT,
  since: at(NOW_S - waitedS),
  releasedAt: null,
  waitedMs: waitedS * 1_000,
  long,
});

/**
 * A turn of `who` that has run `ranS` seconds, its work asked for as it
 * started unless `over` says otherwise.
 */
const turn = (
  who: string,
  ranS: number,
  over: Partial<RunningTurn> = {},
): RunningTurn => ({
  sessionId: parseSessionId(crypto.randomUUID()),
  owner: owner(who),
  source: CHAT,
  ranMs: ranS * 1_000,
  asked: false,
  requestedAt: at(NOW_S - ranS),
  yieldedRecently: false,
  ...over,
});

/** Switched on, every slot taken, nothing on its way back. */
const pass = (over: Partial<YieldFacts>): YieldFacts => ({
  enabled: true,
  afterMs: AFTER_MS,
  askAfterWaitMs: SEAT_RULES.yieldAskAfterWaitMs,
  holdMs: HOLD_MS,
  slotLimit: SLOTS,
  ownerSharePercent: SEAT_RULES.ownerSharePercent,
  free: 0,
  returning: 0,
  owners: [],
  waiting: [],
  turns: [],
  now: at(NOW_S),
  ...over,
});

const NOTHING = { ask: [], withdraw: [] };

describe("yieldsWanted", () => {
  test("a turn running past the yield time is asked to yield when another owner would be picked for its slot", () => {
    const mine = turn("agent:me", AFTER_S);
    expect(
      yieldsWanted(
        pass({
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 60)],
          turns: [mine],
        }),
      ),
    ).toEqual({ ask: [mine.sessionId], withdraw: [] });
  });

  test("the owner running most gives up the work asked for last, not its longest-running turn", () => {
    const latest = turn("agent:big", AFTER_S + 10);
    const longest = turn("agent:big", AFTER_S + 500);
    const other = turn("agent:mid", AFTER_S + 5);
    const verdict = yieldsWanted(
      pass({
        owners: [
          runs("agent:big", 6),
          runs("agent:mid", 4),
          runs("agent:new", 0),
        ],
        waiting: [waits("agent:new", 60)],
        turns: [longest, other, latest],
      }),
    );
    expect(verdict.ask).toEqual([latest.sessionId]);
  });

  test("a second waiting session takes the next turn of whoever then runs most", () => {
    const a1 = turn("agent:a", AFTER_S + 500);
    const a2 = turn("agent:a", AFTER_S + 400);
    const b1 = turn("agent:b", AFTER_S + 300);
    const verdict = yieldsWanted(
      pass({
        // After a2 goes the two run the same, and b's work was asked for
        // after a1's.
        owners: [runs("agent:a", 6), runs("agent:b", 5), runs("agent:new", 0)],
        waiting: [waits("agent:new", 60), waits("agent:newer", 50)],
        turns: [a1, b1, a2],
      }),
    );
    expect(verdict.ask).toEqual([a2.sessionId, b1.sessionId]);
  });

  test("a turn carried on from a yield is ordered by when its work was first asked for, not by when it was carried", () => {
    // Carried just now, its work asked for an hour ago: the turn asked for
    // since then gives its slot first.
    const carried = turn("agent:big", AFTER_S + 5, {
      requestedAt: at(NOW_S - 3_600),
    });
    const later = turn("agent:big", AFTER_S + 900, {
      requestedAt: at(NOW_S - 1_800),
    });
    const verdict = yieldsWanted(
      pass({
        owners: [runs("agent:big", 6), runs("agent:new", 0)],
        waiting: [waits("agent:new", 60)],
        turns: [carried, later],
      }),
    );
    expect(verdict.ask).toEqual([later.sessionId]);
  });

  test("the order a turn is asked by, as a truth table: the owner running most, then not yielded just now, then the work asked for last", () => {
    // Every pair of turns that differ in at least one key: which one is
    // asked follows the keys in this order, each read only on a tie.
    type Cell = { big: boolean; recent: boolean; late: boolean };
    const cells: Cell[] = [];
    for (const big of [true, false]) {
      for (const recent of [true, false]) {
        for (const late of [true, false]) cells.push({ big, recent, late });
      }
    }
    const rank = (c: Cell) => [c.big ? 0 : 1, c.recent ? 1 : 0, c.late ? 0 : 1];
    const ahead = (a: Cell, b: Cell) => {
      const [ra, rb] = [rank(a), rank(b)];
      for (let i = 0; i < ra.length; i += 1) {
        if (ra[i] !== rb[i]) return (ra[i] ?? 0) < (rb[i] ?? 0);
      }
      return false;
    };
    let pairs = 0;
    for (const a of cells) {
      for (const b of cells) {
        if (a === b || (!ahead(a, b) && !ahead(b, a))) continue;
        const make = (c: Cell, n: number) =>
          turn(
            c.big ? "agent:big" : `agent:small-${n}`,
            AFTER_S + (c.late ? 10 : 600),
            { yieldedRecently: c.recent },
          );
        const ta = make(a, 1);
        const tb = make(b, 2);
        const verdict = yieldsWanted(
          pass({
            owners: [
              runs("agent:big", 6),
              runs("agent:small-1", 3),
              runs("agent:small-2", 3),
              runs("agent:new", 0),
            ],
            waiting: [waits("agent:new", 60)],
            turns: [tb, ta],
          }),
        );
        expect(verdict.ask).toEqual([
          ahead(a, b) ? ta.sessionId : tb.sessionId,
        ]);
        pairs += 1;
      }
    }
    expect(pairs).toBeGreaterThan(40);
  });

  test("a session that yielded just now stands behind the others, and still yields when it is the only turn left", () => {
    const recent = turn("agent:big", AFTER_S + 10, { yieldedRecently: true });
    const other = turn("agent:big", AFTER_S + 900);
    const facts = pass({
      owners: [runs("agent:big", 6), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60)],
      turns: [recent, other],
    });
    expect(yieldsWanted(facts).ask).toEqual([other.sessionId]);
    expect(yieldsWanted({ ...facts, turns: [recent] }).ask).toEqual([
      recent.sessionId,
    ]);
  });

  test("a short session asks no turn until it waited past ten seconds on the storage clock, wherever the scheduler's clock stands", () => {
    const mine = turn("agent:me", AFTER_S);
    const facts = (waitedMs: number, skewMs = 0) =>
      pass({
        owners: [runs("agent:me", 2), runs("agent:new", 0)],
        waiting: [{ ...waits("agent:new", 0), waitedMs }],
        turns: [mine],
        now: at(NOW_S + skewMs / 1_000),
      });
    expect(SEAT_RULES.yieldAskAfterWaitMs).toBe(10_000);
    for (const skewMs of [-5_000, 0, 5_000]) {
      expect(yieldsWanted(facts(9_999, skewMs))).toEqual(NOTHING);
      expect(yieldsWanted(facts(10_000, skewMs))).toEqual(NOTHING);
      expect(yieldsWanted(facts(10_001, skewMs)).ask).toEqual([mine.sessionId]);
    }
  });

  test("a turn is asked only once it ran past long work's turn time", () => {
    const facts = (ranMs: number) =>
      pass({
        owners: [runs("agent:me", 2), runs("agent:new", 0)],
        waiting: [waits("agent:new", 60)],
        turns: [{ ...turn("agent:me", 0), ranMs }],
      });
    expect(SEAT_RULES.longTurnSec).toBe(300);
    expect(yieldsWanted(facts(AFTER_MS - 1))).toEqual(NOTHING);
    expect(yieldsWanted(facts(AFTER_MS))).toEqual(NOTHING);
    expect(yieldsWanted(facts(AFTER_MS + 1)).ask).toHaveLength(1);
  });

  test("long work in line asks no turn to yield, however long the turn ran", () => {
    const facts = pass({
      owners: [runs("agent:me", 7), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60, true)],
      turns: [turn("agent:me", AFTER_S), turn("agent:me", AFTER_S * 4)],
    });
    expect(yieldsWanted(facts)).toEqual(NOTHING);
  });

  test("a slot a turn yields goes to the short session, not to long work that waited longer", () => {
    const mine = turn("agent:me", AFTER_S);
    const held = waits("agent:long", 3_600, true);
    const person = waits("agent:new", 60);
    const verdict = verdictOf(
      pass({
        owners: [
          runs("agent:me", 7),
          runs("agent:long", 0),
          runs("agent:new", 0),
        ],
        waiting: [held, person],
        turns: [mine],
      }),
    );
    expect(verdict.ask).toEqual([mine.sessionId]);
    expect(verdict.takers).toEqual([person.sessionId]);
  });

  test("long work asks no turn to yield, and a turn carried back asks none either", () => {
    const back = { ...waits("agent:back", 3_600), carriesYield: true };
    const asked = turn("agent:me", AFTER_S + 5, { asked: true });
    const verdict = verdictOf(
      pass({
        owners: [runs("agent:me", 7), runs("agent:back", 0)],
        waiting: [waits("agent:first", 120, true), back],
        turns: [asked, turn("agent:me", AFTER_S)],
      }),
    );
    expect(verdict).toEqual({
      ask: [],
      withdraw: [asked.sessionId],
      takers: [],
    });
  });

  test("the turn asked is for the short session first in line, though a turn carried back and long work wait ahead of it", () => {
    const mine = turn("agent:me", AFTER_S);
    const back = { ...waits("agent:back", 3_600), carriesYield: true };
    const person = waits("agent:new", 60);
    const verdict = verdictOf(
      pass({
        owners: [
          runs("agent:me", 7),
          runs("agent:back", 0),
          runs("agent:long", 0),
          runs("agent:new", 0),
        ],
        waiting: [back, waits("agent:long", 1_800, true), person],
        turns: [mine, turn("agent:me", AFTER_S + 1)],
      }),
    );
    expect(verdict.ask).toHaveLength(1);
    expect(verdict.takers).toEqual([person.sessionId]);
  });

  test("a free slot goes to the long work first in line: the long work behind it asks no turn to yield", () => {
    expect(
      yieldsWanted(
        pass({
          free: 1,
          owners: [runs("agent:me", 2)],
          waiting: [
            waits("agent:first", 120, true),
            waits("agent:second", 60, true),
          ],
          turns: [turn("agent:me", AFTER_S)],
        }),
      ),
    ).toEqual(NOTHING);
  });

  test("slots free or on their way back for everyone ahead: no turn is asked to yield", () => {
    const facts = {
      owners: [runs("agent:me", 2), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60)],
      turns: [turn("agent:me", AFTER_S)],
    };
    expect(yieldsWanted(pass({ ...facts, free: 1 }))).toEqual(NOTHING);
    expect(yieldsWanted(pass({ ...facts, returning: 1 }))).toEqual(NOTHING);
    expect(yieldsWanted(pass({ ...facts, waiting: [] }))).toEqual(NOTHING);
  });

  test("only its own owner waiting: no yield", () => {
    expect(
      yieldsWanted(
        pass({
          owners: [runs("agent:me", 2)],
          waiting: [waits("agent:me", 3_600)],
          turns: [turn("agent:me", AFTER_S)],
        }),
      ),
    ).toEqual(NOTHING);
  });

  test("owners running as many or more ask no turn to yield", () => {
    for (const theirs of [1, 2, 5]) {
      expect(
        yieldsWanted(
          pass({
            owners: [runs("agent:me", 1), runs("agent:other", theirs)],
            waiting: [waits("agent:other", 3_600)],
            turns: [turn("agent:me", AFTER_S)],
          }),
        ),
      ).toEqual(NOTHING);
    }
  });

  test("an owner that just gave a slot back asks no turn of an owner running the same to yield", () => {
    const facts = (releasedS: number) =>
      pass({
        // Vacated, me would run 1: the same as the owner that waits.
        owners: [runs("agent:me", 2), runs("agent:other", 1, releasedS)],
        waiting: [waits("agent:other", 3_600)],
        turns: [turn("agent:me", AFTER_S)],
      });
    expect(yieldsWanted(facts(NOW_S - 10))).toEqual(NOTHING);
    // Past the hold time the two are compared as anyone is.
    expect(
      yieldsWanted(facts(NOW_S - SEAT_RULES.slotHoldSec - 1)).ask,
    ).toHaveLength(1);
  });

  test("a turn under the yield time is not asked", () => {
    expect(
      yieldsWanted(
        pass({
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 60)],
          turns: [turn("agent:me", AFTER_S - 1)],
        }),
      ),
    ).toEqual(NOTHING);
  });

  test("a yield time under the hold time asks no turn that ran less than the hold time", () => {
    const facts = (ranS: number) =>
      pass({
        afterMs: 1_000,
        owners: [runs("agent:me", 2), runs("agent:new", 0)],
        waiting: [waits("agent:new", 60)],
        turns: [turn("agent:me", ranS)],
      });
    expect(yieldsWanted(facts(SEAT_RULES.slotHoldSec - 1))).toEqual(NOTHING);
    expect(yieldsWanted(facts(SEAT_RULES.slotHoldSec)).ask).toHaveLength(1);
  });

  test("switched off, nothing yields and what was asked is withdrawn", () => {
    const was = turn("agent:me", AFTER_S, { asked: true });
    expect(
      yieldsWanted(
        pass({
          enabled: false,
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 60)],
          turns: [was, turn("agent:me", AFTER_S + 5)],
        }),
      ),
    ).toEqual({ ask: [], withdraw: [was.sessionId] });
  });

  test("no more turns are asked than sessions ahead are left without a slot", () => {
    const turns = [1, 2, 3, 4, 5].map((n) => turn("agent:me", AFTER_S + n));
    const verdict = yieldsWanted(
      pass({
        free: 1,
        returning: 1,
        owners: [
          runs("agent:me", 8),
          runs("agent:a", 0),
          runs("agent:b", 0),
          runs("agent:c", 0),
        ],
        waiting: [
          waits("agent:a", 90),
          waits("agent:b", 80),
          waits("agent:c", 70),
        ],
        turns,
      }),
    );
    // Three wait, two slots are free or coming: one turn is asked.
    expect(verdict.ask).toHaveLength(1);
  });

  test("twenty short sessions waiting ask twenty turns in one pass", () => {
    const turns = Array.from({ length: 20 }, (_, n) =>
      turn("agent:me", AFTER_S + n),
    );
    const waiting = Array.from({ length: 20 }, (_, n) =>
      waits(`agent:w${n}`, 60),
    );
    const verdict = yieldsWanted(
      pass({
        slotLimit: 20,
        owners: [runs("agent:me", 20)],
        waiting,
        turns,
      }),
    );
    expect(verdict.ask).toHaveLength(20);
    expect(new Set(verdict.ask)).toEqual(
      new Set(turns.map((t) => t.sessionId)),
    );
  });

  test("a turn asked before stands while it is still wanted, ahead of any other", () => {
    const was = turn("agent:me", AFTER_S + 1, { asked: true });
    const longer = turn("agent:me", AFTER_S + 900);
    const one = pass({
      owners: [runs("agent:me", 2), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60)],
      turns: [longer, was],
    });
    expect(yieldsWanted(one)).toEqual(NOTHING);
    // A second session waits: the asked turn stands and one more is asked.
    expect(
      yieldsWanted({
        ...one,
        waiting: [...one.waiting, waits("agent:newer", 50)],
      }),
    ).toEqual({ ask: [longer.sessionId], withdraw: [] });
  });

  test("a yield no longer needed is withdrawn before the turn stops", () => {
    const was = turn("agent:me", AFTER_S, { asked: true });
    const facts = {
      owners: [runs("agent:me", 2), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60)],
      turns: [was],
    };
    const withdrawn = { ask: [], withdraw: [was.sessionId] };
    // A slot came the cheap way, or nobody waits any more.
    expect(yieldsWanted(pass({ ...facts, free: 1 }))).toEqual(withdrawn);
    expect(yieldsWanted(pass({ ...facts, returning: 1 }))).toEqual(withdrawn);
    expect(yieldsWanted(pass({ ...facts, waiting: [] }))).toEqual(withdrawn);
    expect(yieldsWanted(pass(facts))).toEqual(NOTHING);
  });

  test("the verdict names who takes each slot, a free one first and then the ones asked for", () => {
    const first = waits("agent:a", 90);
    const second = waits("agent:b", 80);
    const mine = turn("agent:me", AFTER_S);
    const facts = pass({
      free: 1,
      owners: [runs("agent:me", 9), runs("agent:a", 0), runs("agent:b", 0)],
      waiting: [first, second],
      turns: [mine],
    });
    expect(verdictOf(facts)).toEqual({
      ask: [mine.sessionId],
      withdraw: [],
      takers: [first.sessionId, second.sessionId],
    });
    // Without the session a free slot went to, that slot serves the next
    // and no turn is asked.
    expect(verdictOf({ ...facts, waiting: [second] })).toEqual({
      ask: [],
      withdraw: [],
      takers: [second.sessionId],
    });
  });

  test("with no slots nothing is asked", () => {
    expect(
      yieldsWanted(
        pass({
          slotLimit: 0,
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 60)],
          turns: [turn("agent:me", AFTER_S)],
        }),
      ),
    ).toEqual(NOTHING);
  });

  test("yieldsWanted answers every cell of the table and asks in one", () => {
    // waiting owner (another running fewer, another running as many, the
    // turn's own) × ran (past, under) × room (none, a slot coming) ×
    // switched (on, off) × the wait (short work, long work, long work
    // carrying a yielded turn on).
    let cells = 0;
    let asks = 0;
    for (const who of ["fewer", "same", "own"] as const) {
      for (const ran of [AFTER_S, AFTER_S - 1]) {
        for (const returning of [0, 1]) {
          for (const enabled of [true, false]) {
            for (const wait of ["short", "long", "coming back"] as const) {
              cells += 1;
              const waiter: WaitingSession = {
                ...waits(
                  who === "own" ? "agent:me" : "agent:other",
                  3_600,
                  wait !== "short",
                ),
                ...(wait === "coming back" ? { carriesYield: true } : {}),
              };
              const verdict = yieldsWanted(
                pass({
                  enabled,
                  returning,
                  owners: [
                    runs("agent:me", 2),
                    runs("agent:other", who === "same" ? 2 : 0),
                  ],
                  waiting: [waiter],
                  turns: [turn("agent:me", ran)],
                }),
              );
              // Only a short session asks: long work or a turn carried back
              // would trade one long turn for another.
              const expected =
                who === "fewer" &&
                ran >= AFTER_S &&
                enabled &&
                returning === 0 &&
                wait === "short";
              expect(verdict.ask.length === 1).toBe(expected);
              expect(verdict.withdraw).toEqual([]);
              if (expected) asks += 1;
            }
          }
        }
      }
    }
    expect(cells).toBe(72);
    // Another owner running fewer waits with no slot coming, the turn ran
    // long enough and the rule is on: for short work alone.
    expect(asks).toBe(1);
  });
});

/**
 * `yieldsWanted` as it was when each pass of its loop sorted every turn left
 * and asked `planLaunches` for each one in turn: what the faster one is held
 * to.
 */
function sortingYieldsWanted(facts: YieldFacts): YieldVerdict {
  const { slotLimit, ownerSharePercent, now } = facts;
  const asked = facts.turns.filter((turn) => turn.asked);
  const none = (takers: SessionId[] = []): YieldVerdict => ({
    ask: [],
    withdraw: asked.map((turn) => turn.sessionId),
    takers,
  });
  if (!facts.enabled || slotLimit === 0) return none();
  const { launches: ahead } = planLaunches({
    seats: facts.free + facts.returning,
    slotLimit,
    ownerSharePercent,
    owners: facts.owners,
    waiting: facts.waiting,
    now,
  });
  const served = new Set<string>(ahead.map((launch) => launch.sessionId));
  let left = facts.waiting.filter(
    (waits) =>
      !served.has(waits.sessionId) &&
      !waits.long &&
      waits.carriesYield !== true &&
      !waits.returnedForRoom &&
      waits.waitedMs > facts.askAfterWaitMs,
  );
  const takers = ahead.map((launch) => launch.sessionId);
  if (left.length === 0) return none(takers);
  const owners = new Map(facts.owners.map((o) => [o.owner, { ...o }]));
  const ownerOf = (key: QueueOwnerKey) => {
    let found = owners.get(key);
    if (found === undefined) {
      found = { owner: key, running: 0, releasedAt: null, lastSource: null };
      owners.set(key, found);
    }
    return found;
  };
  const takes = (launch: PlannedLaunch) => {
    const taker = ownerOf(launch.owner);
    taker.running += 1;
    taker.lastSource = launch.source;
  };
  for (const launch of ahead) takes(launch);

  let candidates = facts.turns.filter(
    (turn) => turn.ranMs > facts.afterMs && turn.ranMs >= facts.holdMs,
  );
  const chosen: RunningTurn[] = [];
  while (left.length > 0 && candidates.length > 0) {
    const [next] = [...candidates].sort(
      (a, b) =>
        Number(b.asked) - Number(a.asked) ||
        ownerOf(b.owner).running - ownerOf(a.owner).running ||
        Number(a.yieldedRecently) - Number(b.yieldedRecently) ||
        b.requestedAt.getTime() - a.requestedAt.getTime() ||
        (a.sessionId < b.sessionId ? -1 : 1),
    );
    if (next === undefined) break;
    candidates = candidates.filter((turn) => turn !== next);
    const {
      launches: [picked],
    } = planLaunches({
      seats: 1,
      slotLimit,
      ownerSharePercent,
      owners: [...owners.values()],
      waiting: left,
      vacate: {
        sessionId: next.sessionId,
        owner: next.owner,
        source: next.source,
        long: false,
        at: now,
        holdMs: facts.holdMs,
      },
    });
    if (
      picked === undefined ||
      picked.sessionId === next.sessionId ||
      picked.owner === next.owner
    ) {
      continue;
    }
    chosen.push(next);
    const gives = ownerOf(next.owner);
    gives.running = Math.max(0, gives.running - 1);
    gives.releasedAt = now;
    takes(picked);
    takers.push(picked.sessionId);
    left = left.filter((waits) => waits.sessionId !== picked.sessionId);
  }
  return {
    ask: chosen.filter((turn) => !turn.asked).map((turn) => turn.sessionId),
    withdraw: asked
      .filter((turn) => !chosen.includes(turn))
      .map((turn) => turn.sessionId),
    takers,
  };
}

describe("yieldsWanted against the loop that sorted every pass", () => {
  // Session ids only order and tell turns apart; a turn and a waiting session
  // may share one, as a session with a turn running can queue another.
  const IDS = Array.from({ length: 24 }, () =>
    parseSessionId(crypto.randomUUID()),
  );
  const OWNERS = ["agent:a", "agent:b", "agent:c", "user:d"].map(owner);
  const SOURCES = ["chat", "routine:nightly"].map((key) =>
    queueSourceKeySchema.parse(key),
  );
  const idAt = (index: number) => {
    const found = IDS[index % IDS.length];
    if (found === undefined) throw new Error("no session id");
    return found;
  };

  const ownerArb = fc.constantFrom(...OWNERS);
  const sourceArb = fc.constantFrom(...SOURCES);
  const secondsArb = fc.integer({ min: 0, max: 3 });

  const turnArb = (index: number) =>
    fc
      .record({
        owner: ownerArb,
        source: sourceArb,
        ranMs: fc.constantFrom(
          0,
          HOLD_MS - 1,
          HOLD_MS,
          AFTER_MS,
          AFTER_MS + 1,
          AFTER_MS + 1,
          AFTER_MS + 1,
          AFTER_MS + HOLD_MS,
          AFTER_MS + HOLD_MS,
          AFTER_MS + HOLD_MS,
        ),
        asked: fc.constantFrom(false, false, false, true),
        requestedS: secondsArb,
        yieldedRecently: fc.boolean(),
      })
      .map(
        (turn): RunningTurn => ({
          sessionId: idAt(index),
          owner: turn.owner,
          source: turn.source,
          ranMs: turn.ranMs,
          asked: turn.asked,
          requestedAt: at(NOW_S - turn.requestedS),
          yieldedRecently: turn.yieldedRecently,
        }),
      );

  const waitingArb = (index: number) =>
    fc
      .record({
        owner: ownerArb,
        source: sourceArb,
        sinceS: fc.integer({ min: 0, max: 60 }),
        releasedS: fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
        waitedMs: fc.constantFrom(
          0,
          SEAT_RULES.yieldAskAfterWaitMs,
          SEAT_RULES.yieldAskAfterWaitMs + 1,
          60_000,
          60_000,
          60_000,
        ),
        long: fc.constantFrom(false, false, false, false, false, true),
        returnedForRoom: fc.constantFrom(
          false,
          false,
          false,
          false,
          false,
          true,
        ),
        carriesYield: fc.constantFrom(false, false, false, false, false, true),
      })
      .map(
        (wait): WaitingSession => ({
          sessionId: idAt(index + 6),
          owner: wait.owner,
          source: wait.source,
          since: at(NOW_S - wait.sinceS),
          releasedAt:
            wait.releasedS === null ? null : at(NOW_S - wait.releasedS),
          waitedMs: wait.waitedMs,
          long: wait.long && !wait.carriesYield,
          returnedForRoom: wait.returnedForRoom,
          carriesYield: wait.carriesYield,
        }),
      );

  const factsArb = fc
    .record({
      enabled: fc.constantFrom(true, true, true, false),
      slotLimit: fc.constantFrom(0, 4, 10, 10, 10, 20),
      free: fc.constantFrom(0, 0, 0, 1, 2),
      returning: fc.constantFrom(0, 0, 0, 1, 2),
      running: fc.array(fc.constantFrom(0, 0, 1, 3, 6, 9), {
        minLength: OWNERS.length,
        maxLength: OWNERS.length,
      }),
      turnCount: fc.integer({ min: 1, max: 12 }),
      waitingCount: fc.integer({ min: 1, max: 12 }),
    })
    .chain((shape) =>
      fc
        .tuple(
          fc.tuple(
            ...Array.from({ length: shape.turnCount }, (_, i) => turnArb(i)),
          ),
          fc.tuple(
            ...Array.from({ length: shape.waitingCount }, (_, i) =>
              waitingArb(i),
            ),
          ),
        )
        .map(
          ([turns, waiting]): YieldFacts => ({
            ...pass({}),
            enabled: shape.enabled,
            slotLimit: shape.slotLimit,
            free: shape.free,
            returning: shape.returning,
            owners: OWNERS.slice(0, 3).map((key, i) => ({
              owner: key,
              running: shape.running[i] ?? 0,
              releasedAt: null,
              lastSource: null,
            })),
            turns,
            waiting,
          }),
        ),
    );

  test("it gives the verdict the loop that sorted every pass gave, in the same order", () => {
    let asking = 0;
    let several = 0;
    let sharing = 0;
    assertProperty(
      fc.property(factsArb, (facts) => {
        const verdict = verdictOf(facts);
        expect(verdict).toEqual(sortingYieldsWanted(facts));
        if (verdict.ask.length > 0) asking += 1;
        if (verdict.ask.length > 1) several += 1;
        const waitingIds = new Set<string>(
          facts.waiting.map((w) => w.sessionId),
        );
        if (facts.turns.some((t) => waitingIds.has(t.sessionId))) sharing += 1;
      }),
      { runs: 500 },
    );
    // The values must reach the cases the order and the turns turned down
    // are about, not only empty passes.
    expect(asking).toBeGreaterThan(30);
    expect(several).toBeGreaterThan(5);
    expect(sharing).toBeGreaterThan(30);
  });
});
