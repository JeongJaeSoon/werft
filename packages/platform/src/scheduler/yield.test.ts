import { describe, expect, test } from "bun:test";
import { parseSessionId } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  longShare,
  type OwnerFacts,
  planLaunches,
  SEAT_RULES,
  type WaitingSession,
} from "./launch-order.ts";
import {
  type RunningTurn,
  yieldsWanted as verdictOf,
  type YieldFacts,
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
const AFTER_S = SEAT_RULES.turnYieldAfterSec;
const AFTER_MS = AFTER_S * 1_000;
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
  long,
});

/** A turn of `who` that has run `ranS` seconds. */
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
  ...over,
});

/** Switched on, every slot taken, nothing on its way back. */
const pass = (over: Partial<YieldFacts>): YieldFacts => ({
  enabled: true,
  afterMs: AFTER_MS,
  holdMs: HOLD_MS,
  slotLimit: SLOTS,
  ownerSharePercent: SEAT_RULES.ownerSharePercent,
  longSharePercent: SEAT_RULES.longSharePercent,
  longRunning: 0,
  free: 0,
  returning: 0,
  owners: [],
  waiting: [],
  turns: [],
  perPassCap: 10,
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

  test("the owner running most gives up its longest-running turn first", () => {
    const short = turn("agent:big", AFTER_S + 10);
    const longest = turn("agent:big", AFTER_S + 500);
    const other = turn("agent:mid", AFTER_S + 900);
    const verdict = yieldsWanted(
      pass({
        owners: [
          runs("agent:big", 6),
          runs("agent:mid", 4),
          runs("agent:new", 0),
        ],
        waiting: [waits("agent:new", 60)],
        turns: [short, other, longest],
      }),
    );
    expect(verdict.ask).toEqual([longest.sessionId]);
  });

  test("a second waiting session takes the next turn of whoever then runs most", () => {
    const a1 = turn("agent:a", AFTER_S + 500);
    const a2 = turn("agent:a", AFTER_S + 400);
    const b1 = turn("agent:b", AFTER_S + 900);
    const verdict = yieldsWanted(
      pass({
        // After a1 goes the two run the same, and b's turn ran longer.
        owners: [runs("agent:a", 6), runs("agent:b", 5), runs("agent:new", 0)],
        waiting: [waits("agent:new", 60), waits("agent:newer", 50)],
        turns: [a2, b1, a1],
      }),
    );
    expect(verdict.ask).toEqual([a1.sessionId, b1.sessionId]);
  });

  test("work the long share holds back asks no turn to yield, however long the turn ran", () => {
    const facts = pass({
      longRunning: longShare(SLOTS),
      owners: [runs("agent:me", 7), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60, true)],
      turns: [turn("agent:me", AFTER_S), turn("agent:me", AFTER_S * 4)],
    });
    // The line itself gives that session no slot while long work is full.
    expect(
      planLaunches({ ...facts, seats: 1 }).heldBack.map(String),
    ).toHaveLength(1);
    expect(yieldsWanted(facts)).toEqual(NOTHING);
  });

  test("a turn that yields keeps its place in the long share: its slot goes to the short session, not to long work that waited longer", () => {
    const mine = turn("agent:me", AFTER_S);
    const held = waits("agent:long", 3_600, true);
    const person = waits("agent:new", 60);
    const verdict = verdictOf(
      pass({
        longRunning: longShare(SLOTS),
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

  test("long work asks no turn to yield even with room in the long share, and a turn carried back asks none either", () => {
    const back = { ...waits("agent:back", 3_600), carriesYield: true };
    const asked = turn("agent:me", AFTER_S + 5, { asked: true });
    const verdict = verdictOf(
      pass({
        longRunning: longShare(SLOTS) - 2,
        longHeld: longShare(SLOTS) - 3,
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
        longRunning: longShare(SLOTS),
        longHeld: longShare(SLOTS) - 1,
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

  test("long work a free slot goes to fills the long share: the long work behind it asks no turn to yield", () => {
    expect(
      yieldsWanted(
        pass({
          // One long slot left, and the free slot's taker fills it.
          longRunning: longShare(SLOTS) - 1,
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

  test("no more new turns are asked in one pass than the cap", () => {
    const turns = [1, 2, 3, 4].map((n) => turn("agent:me", AFTER_S + n));
    const verdict = yieldsWanted(
      pass({
        perPassCap: 2,
        owners: [runs("agent:me", 10)],
        waiting: ["a", "b", "c", "d"].map((who) => waits(`agent:${who}`, 60)),
        turns,
      }),
    );
    expect(verdict.ask).toHaveLength(2);
  });

  test("a turn asked before stands while it is still wanted, ahead of any other, and is not counted against the cap", () => {
    const was = turn("agent:me", AFTER_S + 1, { asked: true });
    const longer = turn("agent:me", AFTER_S + 900);
    const one = pass({
      owners: [runs("agent:me", 2), runs("agent:new", 0)],
      waiting: [waits("agent:new", 60)],
      turns: [longer, was],
    });
    expect(yieldsWanted(one)).toEqual(NOTHING);
    // A second session waits: the asked turn stands and one more is asked,
    // even with the pass's cap spent on nothing new.
    expect(
      yieldsWanted({
        ...one,
        perPassCap: 1,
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
    // switched (on, off) × the wait (short work, long work the full share
    // holds back, long work carrying a yielded turn on).
    let cells = 0;
    let asks = 0;
    for (const who of ["fewer", "same", "own"] as const) {
      for (const ran of [AFTER_S, AFTER_S - 1]) {
        for (const returning of [0, 1]) {
          for (const enabled of [true, false]) {
            for (const wait of ["short", "held back", "coming back"] as const) {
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
                  longRunning: longShare(SLOTS),
                  owners: [
                    runs("agent:me", 2),
                    runs("agent:other", who === "same" ? 2 : 0),
                  ],
                  waiting: [waiter],
                  turns: [turn("agent:me", ran)],
                }),
              );
              // Only a short session asks: long work the share holds back
              // takes no slot, and a turn carried back would trade one long
              // turn for another.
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
