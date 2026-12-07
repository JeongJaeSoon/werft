import { describe, expect, test } from "bun:test";
import {
  parseSessionId,
  TURN_YIELD_AFTER_SEC_DEFAULT,
  TURN_YIELD_ENABLED_DEFAULT,
} from "@werft-ai/contracts";
import {
  type QueueSourceKey,
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  entrustedSeats,
  type LaunchPlan,
  longShare,
  type OwnerFacts,
  ownerThreshold,
  planLaunches,
  SEAT_RULES,
  type Vacate,
  type WaitingSession,
  yieldReturnWaits,
} from "./launch-order.ts";

const T0 = Date.parse("2026-12-06T00:00:00Z");
const at = (seconds: number) => new Date(T0 + seconds * 1_000);
const ADVANCE_S = SEAT_RULES.humanTieAdvanceMs / 1_000;
const owner = (key: string) => queueOwnerKeySchema.parse(key);
const CHAT = queueSourceKeySchema.parse("chat");
const KEY = queueSourceKeySchema.parse(`key:${crypto.randomUUID()}`);

/** Sessions by name: ids are made per run, expectations read names. */
function line() {
  const names = new Map<string, string>();
  const ids = new Map<string, ReturnType<typeof parseSessionId>>();
  const id = (name: string) => {
    let found = ids.get(name);
    if (found === undefined) {
      found = parseSessionId(crypto.randomUUID());
      ids.set(name, found);
      names.set(found, name);
    }
    return found;
  };
  return {
    id,
    waiting: (
      name: string,
      who: string,
      sinceS: number,
      extra: {
        source?: QueueSourceKey;
        releasedS?: number;
        long?: boolean;
        carriesYield?: boolean;
        gaveSlotByYield?: boolean;
        returnedForRoom?: boolean;
      } = {},
    ): WaitingSession => ({
      sessionId: id(name),
      owner: owner(who),
      source: extra.source ?? CHAT,
      since: at(sinceS),
      releasedAt: extra.releasedS === undefined ? null : at(extra.releasedS),
      long: extra.long ?? false,
      ...(extra.carriesYield ? { carriesYield: true } : {}),
      ...(extra.gaveSlotByYield ? { gaveSlotByYield: true } : {}),
      ...(extra.returnedForRoom ? { returnedForRoom: true } : {}),
    }),
    name: (sessionId: string) => names.get(sessionId) ?? sessionId,
    names: (plan: LaunchPlan) =>
      plan.launches.map((p) => names.get(p.sessionId) ?? p.sessionId),
    heldBack: (plan: LaunchPlan) =>
      plan.heldBack.map((sessionId) => names.get(sessionId) ?? sessionId),
  };
}

const facts = (
  who: string,
  running: number,
  extra: { releasedS?: number | undefined; lastSource?: QueueSourceKey } = {},
): OwnerFacts => ({
  owner: owner(who),
  running,
  releasedAt: extra.releasedS === undefined ? null : at(extra.releasedS),
  lastSource: extra.lastSource ?? null,
});

describe("planLaunches", () => {
  test("the seat rules' defaults: a person's tie moves 120 s earlier, an owner runs many from 10% of the slots and never under one, a slot is held 120 s, long work is a turn open 300 s or a session that ran 1800 s in a day and is newly given 70% of the slots, and a yielded slot is kept for its short session 30 s", () => {
    expect(SEAT_RULES).toEqual({
      humanTieAdvanceMs: 120_000,
      ownerSharePercent: 10,
      slotHoldSec: 120,
      longSharePercent: 70,
      longTurnSec: 300,
      longSessionSec: 1_800,
      longSessionWindowSec: 86_400,
      // Not settled yet: read by name, so a change of either moves no test.
      turnYieldEnabled: TURN_YIELD_ENABLED_DEFAULT,
      turnYieldAfterSec: TURN_YIELD_AFTER_SEC_DEFAULT,
      yieldEntrustMs: 30_000,
    });
    expect(
      [0, 1, 10, 19, 20, 2_000].map((slots) => ownerThreshold(slots)),
    ).toEqual([1, 1, 1, 1, 2, 200]);
    // The installation's own percent, when it saved one.
    expect(ownerThreshold(20, 50)).toBe(10);
    expect(ownerThreshold(3, 1)).toBe(1);
    expect([0, 1, 3, 10, 2_000].map((slots) => longShare(slots))).toEqual([
      1, 1, 2, 7, 1_400,
    ]);
    expect(longShare(3, 34)).toBe(1);
  });

  test("the owner running fewest goes first, whoever waited longer", () => {
    const l = line();
    const planned = planLaunches({
      seats: 10,
      slotLimit: 10,
      owners: [facts("agent:busy", 2), facts("agent:idle", 0)],
      waiting: [
        l.waiting("busy1", "agent:busy", 0),
        l.waiting("idle1", "agent:idle", 50),
      ],
    });
    expect(l.names(planned)).toEqual(["idle1", "busy1"]);
  });

  describe("owners running the same go by when the owner got in line", () => {
    const cases: Array<{
      name: string;
      aReleasedS?: number;
      expected: string[];
    }> = [
      {
        name: "the owner whose oldest wait is older, when neither gave a slot back since",
        expected: ["a1", "b1"],
      },
      {
        name: "not before the owner last gave a slot back: a slot given back at 10 s is in line from 10 s",
        aReleasedS: 10,
        expected: ["b1", "a1"],
      },
      {
        name: "a slot given back before the oldest wait changes nothing",
        aReleasedS: -30,
        expected: ["a1", "b1"],
      },
    ];
    for (const row of cases) {
      test(row.name, () => {
        const l = line();
        const planned = planLaunches({
          seats: 10,
          slotLimit: 10,
          owners: [
            facts("agent:a", 1, { releasedS: row.aReleasedS }),
            facts("agent:b", 1),
          ],
          waiting: [
            l.waiting("a1", "agent:a", 0),
            l.waiting("b1", "agent:b", 5),
          ],
        });
        expect(l.names(planned)).toEqual(row.expected);
      });
    }
  });

  describe("a person's line counts earlier by the advance, only between owners running the same", () => {
    const cases: Array<{
      name: string;
      personSinceS: number;
      personRunning: number;
      expected: string[];
    }> = [
      {
        name: "a person who came inside the advance goes before the agent",
        personSinceS: ADVANCE_S - 1,
        personRunning: 0,
        expected: ["person1", "robot1"],
      },
      {
        name: "a person who came past the advance waits behind the agent",
        personSinceS: ADVANCE_S + 1,
        personRunning: 0,
        expected: ["robot1", "person1"],
      },
      {
        name: "a person running more than the agent waits behind it, however early",
        personSinceS: -ADVANCE_S,
        personRunning: 1,
        expected: ["robot1", "person1"],
      },
    ];
    for (const row of cases) {
      test(row.name, () => {
        const l = line();
        const planned = planLaunches({
          seats: 10,
          slotLimit: 10,
          owners: [
            facts("user:alice", row.personRunning),
            facts("agent:robot", 0),
          ],
          waiting: [
            l.waiting("robot1", "agent:robot", 0),
            l.waiting("person1", "user:alice", row.personSinceS),
          ],
        });
        expect(l.names(planned)).toEqual(row.expected);
      });
    }
  });

  test("a pick whose owner already runs the threshold is marked as running many; every pick counts as one more run", () => {
    const l = line();
    const slotsForThresholdOfOne = 100 / SEAT_RULES.ownerSharePercent;
    expect(ownerThreshold(slotsForThresholdOfOne)).toBe(1);
    const planned = planLaunches({
      seats: 10,
      slotLimit: slotsForThresholdOfOne,
      owners: [facts("agent:a", 0), facts("agent:b", 1)],
      waiting: [
        l.waiting("a1", "agent:a", 0),
        l.waiting("a2", "agent:a", 1),
        l.waiting("b1", "agent:b", 2),
      ],
    });
    expect(
      planned.launches.map((p) => [l.name(p.sessionId), p.ownerRunsMany]),
    ).toEqual([
      ["a1", false],
      ["a2", true],
      ["b1", true],
    ]);
  });

  test("within a source sessions go by their place in line, not before the session last gave a slot back", () => {
    const l = line();
    const planned = planLaunches({
      seats: 10,
      slotLimit: 10,
      owners: [],
      waiting: [
        l.waiting("late", "agent:a", 20),
        l.waiting("early", "agent:a", 0),
        l.waiting("gaveBack", "agent:a", 5, { releasedS: 30 }),
      ],
    });
    expect(l.names(planned)).toEqual(["early", "late", "gaveBack"]);
  });

  test("one owner's sources take turns, from the one after its last pick", () => {
    const l = line();
    const planned = planLaunches({
      seats: 10,
      slotLimit: 10,
      owners: [facts("user:alice", 0, { lastSource: CHAT })],
      waiting: [
        l.waiting("chat1", "user:alice", 0),
        l.waiting("chat2", "user:alice", 1),
        l.waiting("key1", "user:alice", 10, { source: KEY }),
        l.waiting("key2", "user:alice", 11, { source: KEY }),
      ],
    });
    expect(l.names(planned)).toEqual(["key1", "chat1", "key2", "chat2"]);
  });

  test("never more than the seats asked for", () => {
    const l = line();
    const planned = planLaunches({
      seats: 2,
      slotLimit: 10,
      owners: [],
      waiting: [
        l.waiting("a1", "agent:a", 0),
        l.waiting("b1", "agent:b", 1),
        l.waiting("c1", "agent:c", 2),
      ],
    });
    expect(l.names(planned)).toEqual(["a1", "b1"]);
  });

  describe("long work is newly given the long share of the slots", () => {
    const SLOTS = 10;
    const FULL = longShare(SLOTS);

    test("a short job is launched while the long share is full", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("short1", "agent:b", 5),
        ],
      });
      expect(l.names(plan)).toEqual(["short1"]);
      expect(l.heldBack(plan)).toEqual(["long1"]);
    });

    test("a long session's next turn is launched while the long share has room", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: FULL - 1,
        owners: [],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("long2", "agent:b", 5, { long: true }),
        ],
      });
      // The first long pick fills the share; the next is held back.
      expect(l.names(plan)).toEqual(["long1"]);
      expect(plan.launches[0]?.long).toBe(true);
      expect(l.heldBack(plan)).toEqual(["long2"]);
    });

    test("a session past its day's run time waits while the long share is full", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [l.waiting("long1", "agent:a", 0, { long: true })],
      });
      expect(l.names(plan)).toEqual([]);
      expect(l.heldBack(plan)).toEqual(["long1"]);
    });

    test("long turns already past the share keep running; only new long work waits", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: FULL + 2,
        owners: [],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("short1", "agent:a", 5),
        ],
      });
      expect(l.names(plan)).toEqual(["short1"]);
      expect(l.heldBack(plan)).toEqual(["long1"]);
    });

    test("a long job the share holds back does not hold up the work behind it", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [
          l.waiting("aLong", "agent:a", 0, { long: true }),
          l.waiting("aShort", "agent:a", 5),
          l.waiting("bShort", "agent:b", 10),
        ],
      });
      expect(l.names(plan)).toEqual(["aShort", "bShort"]);
      expect(l.heldBack(plan)).toEqual(["aLong"]);
    });

    test("the installation's own long share is the one judged", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longSharePercent: 100,
        longRunning: FULL,
        owners: [],
        waiting: [l.waiting("long1", "agent:a", 0, { long: true })],
      });
      expect(l.names(plan)).toEqual(["long1"]);
    });
  });

  describe("a turn that yielded keeps its place in the long share until it is back", () => {
    const SLOTS = 10;
    const FULL = longShare(SLOTS);
    const carried = { long: true, carriesYield: true };

    test("ten slots and a long share of seven: three sessions carrying yielded turns on take the three free slots though the share is full, and are not counted again", () => {
      expect(FULL).toBe(7);
      const l = line();
      // Four long turns run and three wait to come back: seven counted.
      const plan = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [
          l.waiting("y1", "agent:a", 0, carried),
          l.waiting("y2", "agent:b", 1, carried),
          l.waiting("y3", "agent:c", 2, carried),
        ],
      });
      expect(l.names(plan)).toEqual(["y1", "y2", "y3"]);
      expect(l.heldBack(plan)).toEqual([]);
      // Already counted while it waited: no reservation counts it anew.
      expect(plan.launches.map((launch) => launch.long)).toEqual([
        false,
        false,
        false,
      ]);
    });

    test("sessions coming back take no more slots than are free: two free slots and three sessions carrying yielded turns on launch two", () => {
      const l = line();
      const plan = planLaunches({
        seats: 2,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [
          l.waiting("y1", "agent:a", 0, carried),
          l.waiting("y2", "agent:b", 1, carried),
          l.waiting("y3", "agent:c", 2, carried),
        ],
      });
      expect(l.names(plan)).toEqual(["y1", "y2"]);
    });

    test("back into a share that holds more than its slots with a short session in line, a session carrying a yielded turn on is long work like any other: held back while long work holds more than seven, it takes a free slot once long work holds seven with it", () => {
      const l = line();
      const waiting = [
        l.waiting("back", "agent:a", 0, carried),
        l.waiting("short", "agent:b", 5),
      ];
      // New long work took its long slot while it was out of line.
      const over = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        longRunning: FULL + 1,
        owners: [],
        waiting,
      });
      expect(l.names(over)).toEqual(["short"]);
      expect(l.heldBack(over)).toEqual(["back"]);

      const inPlace = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting,
      });
      expect(l.names(inPlace)).toEqual(["back", "short"]);
      expect(inPlace.launches.map((launch) => launch.long)).toEqual([
        false,
        false,
      ]);
    });

    test("a long session's slot given back makes room: with long work one past the share, a session carrying a yielded turn on takes the slot a long session gives back", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: SLOTS,
        longRunning: FULL + 1,
        owners: [],
        waiting: [l.waiting("back", "agent:b", 0, carried)],
        vacate: {
          sessionId: l.id("mine"),
          owner: owner("agent:a"),
          source: CHAT,
          at: at(1_000),
          holdMs: 0,
          long: true,
        },
      });
      expect(l.names(plan)).toEqual(["back"]);
    });

    test("other long work is still held back while the share is full, behind a session that carries a yielded turn on", () => {
      const l = line();
      const plan = planLaunches({
        seats: 2,
        slotLimit: SLOTS,
        longRunning: FULL,
        owners: [],
        waiting: [
          l.waiting("waited", "agent:a", 0, { long: true }),
          l.waiting("back", "agent:b", 5, carried),
        ],
      });
      expect(l.names(plan)).toEqual(["back"]);
      expect(l.heldBack(plan)).toEqual(["waited"]);
    });

    test("coming back takes none of the share: with one long slot left, the session coming back and one new long session launch, and the next long one waits", () => {
      const l = line();
      const plan = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        // The one away is among the six counted.
        longRunning: FULL - 1,
        owners: [],
        waiting: [
          l.waiting("back", "agent:a", 0, carried),
          l.waiting("new1", "agent:b", 1, { long: true }),
          l.waiting("new2", "agent:c", 2, { long: true }),
        ],
      });
      expect(l.names(plan)).toEqual(["back", "new1"]);
      expect(l.heldBack(plan)).toEqual(["new2"]);
    });

    test("more turns yielded than the long share has slots and no long slot held: seven come back, first in line first, and the eighth waits for a long slot", () => {
      const l = line();
      const waiting = Array.from({ length: 8 }, (_, index) =>
        l.waiting(`y${index}`, `agent:y${index}`, index, carried),
      );
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: 8,
        longHeld: 0,
        owners: [],
        waiting,
      });
      expect(l.names(plan)).toEqual(["y0", "y1", "y2", "y3", "y4", "y5", "y6"]);
      expect(plan.launches.every((launch) => !launch.long)).toBe(true);
      expect(l.heldBack(plan)).toEqual(["y7"]);

      // Back, the seven hold seven long slots: one ends, and the eighth
      // takes the slot it leaves.
      const next = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        longRunning: 7,
        longHeld: 6,
        owners: [],
        waiting: [l.waiting("y7", "agent:y7", 7, carried)],
      });
      expect(l.names(next)).toEqual(["y7"]);
    });

    test("two back over the share at once with one long slot left: the one first in line comes back now, whichever is read first, and the other waits", () => {
      const l = line();
      const first = l.waiting("first", "agent:b", 0, carried);
      const second = l.waiting("second", "agent:a", 5, carried);
      const plan = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        longRunning: FULL + 1,
        longHeld: FULL - 1,
        owners: [],
        waiting: [second, first],
      });
      expect(l.names(plan)).toEqual(["first"]);
      expect(plan.launches[0]?.carriesYield).toBe(true);
      expect(l.heldBack(plan)).toEqual(["second"]);
    });

    test("a line read short of the sessions carrying yielded turns on still gives those it read the long slots nobody holds", () => {
      const l = line();
      // Twelve wait to come back and the read stopped at three.
      const plan = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        longRunning: 12,
        longHeld: 0,
        owners: [],
        waiting: [0, 1, 2].map((index) =>
          l.waiting(`y${index}`, `agent:y${index}`, index, carried),
        ),
      });
      expect(l.names(plan)).toEqual(["y0", "y1", "y2"]);
    });

    describe("back over the long share, it waits only behind other work in line", () => {
      // Two slots and a long share of one: a long turn holds one slot, and
      // the turn that yielded is back with no long slot left.
      const scene = (waiting: WaitingSession[]) => ({
        seats: 1,
        slotLimit: 2,
        longSharePercent: 1,
        longRunning: 2,
        longHeld: 1,
        owners: [],
        waiting,
      });

      test("the yield-return rule: it waits with one other in line, and not with none", () => {
        expect(longShare(2, 1)).toBe(1);
        expect(yieldReturnWaits(0)).toBe(false);
        expect(yieldReturnWaits(1)).toBe(true);
      });

      test("two slots, the long share full and no one else in line: the session coming back takes the free slot on that pass, and only a free one", () => {
        const l = line();
        const plan = planLaunches(
          scene([l.waiting("back", "agent:a", 0, carried)]),
        );
        expect(l.names(plan)).toEqual(["back"]);
        expect(l.heldBack(plan)).toEqual([]);
        expect(plan.launches).toEqual([
          {
            sessionId: l.id("back"),
            owner: owner("agent:a"),
            source: CHAT,
            ownerRunsMany: false,
            long: false,
            carriesYield: true,
            freeSlotOnly: true,
          },
        ]);
      });

      test("with a short session in line the short session takes the free slot and the session coming back waits", () => {
        const l = line();
        const plan = planLaunches(
          scene([
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("short", "agent:b", 5),
          ]),
        );
        expect(l.names(plan)).toEqual(["short"]);
        expect(l.heldBack(plan)).toEqual(["back"]);
      });

      test("with a person's turn in line the person's turn takes the free slot and the session coming back waits", () => {
        const l = line();
        const plan = planLaunches(
          scene([
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("person", "user:p", 5),
          ]),
        );
        expect(l.names(plan)).toEqual(["person"]);
        expect(l.heldBack(plan)).toEqual(["back"]);
      });

      test("with other long work in line the session coming back waits, and the free slot goes to neither", () => {
        const l = line();
        const plan = planLaunches(
          scene([
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("long", "agent:b", 5, { long: true }),
          ]),
        );
        expect(l.names(plan)).toEqual([]);
        expect(l.heldBack(plan)).toEqual(["back", "long"]);
      });

      test("with another session coming back in line both wait: each is other work to the other", () => {
        const l = line();
        const plan = planLaunches({
          ...scene([
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("back2", "agent:b", 5, carried),
          ]),
          longRunning: 3,
        });
        expect(l.names(plan)).toEqual([]);
        expect(l.heldBack(plan)).toEqual(["back", "back2"]);
      });

      test("a session the line's read left out is other work: the session coming back waits on a later page and on a read cut short", () => {
        const l = line();
        const plan = planLaunches({
          ...scene([l.waiting("back", "agent:a", 0, carried)]),
          othersInLine: 1,
        });
        expect(l.names(plan)).toEqual([]);
        expect(l.heldBack(plan)).toEqual(["back"]);
      });

      test("a session asking to keep its slot at its turn's end is other work: it keeps the slot and the session coming back waits", () => {
        const l = line();
        const plan = planLaunches({
          ...scene([l.waiting("back", "agent:a", 0, carried)]),
          vacate: {
            sessionId: l.id("mine"),
            owner: owner("agent:b"),
            source: CHAT,
            at: at(1_000),
            holdMs: 0,
            long: false,
          },
        });
        expect(l.names(plan)).toEqual(["mine"]);
        expect(l.heldBack(plan)).toEqual(["back"]);
      });

      test("within the share it is never held back, whoever else is in line: it comes back ahead of the short session behind it, and new long work waits", () => {
        const l = line();
        const plan = planLaunches({
          ...scene([
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("short", "agent:b", 5),
            l.waiting("long", "agent:c", 10, { long: true }),
          ]),
          seats: 2,
          // No long slot is held: its own place is the one left.
          longRunning: 1,
          longHeld: 0,
        });
        expect(l.names(plan)).toEqual(["back", "short"]);
        expect(l.heldBack(plan)).toEqual(["long"]);
        expect(plan.launches[0]).toEqual({
          sessionId: l.id("back"),
          owner: owner("agent:a"),
          source: CHAT,
          ownerRunsMany: false,
          long: false,
          carriesYield: true,
        });
      });
    });

    describe("a slot a turn yielded is kept for the short session it was asked for", () => {
      const NOW_S = 1_000;
      const YIELDED_S = NOW_S - 5;
      const ENTRUST_S = SEAT_RULES.yieldEntrustMs / 1_000;
      // Six long slots held, `back` back over a share long work filled while
      // it was away, and `mine` yielded five seconds ago for `short`, which
      // came a second ago: in line both turns are ahead of it.
      const scene = (
        l: ReturnType<typeof line>,
        over: { gaveSlotByYield?: boolean; short?: boolean } = {},
      ) => ({
        slotLimit: SLOTS,
        longRunning: FULL + 1,
        longHeld: FULL - 1,
        owners: [],
        waiting: [
          l.waiting("back", "agent:back", 0, { ...carried, releasedS: 0 }),
          l.waiting("mine", "agent:me", YIELDED_S, {
            ...carried,
            releasedS: YIELDED_S,
            gaveSlotByYield: over.gaveSlotByYield ?? true,
          }),
          l.waiting("z", "agent:z", 10, { long: true }),
          ...(over.short === false
            ? []
            : [l.waiting("short", "agent:short", NOW_S - 1)]),
        ],
      });

      test("neither the turn back over the share first in line, nor the turn that yielded, nor long work takes it; the turn that yielded keeps its long slot and the one back over the share waits", () => {
        const l = line();
        const one = planLaunches({ ...scene(l), seats: 1, now: at(NOW_S) });
        expect(l.names(one)).toEqual(["short"]);

        const all = planLaunches({ ...scene(l), seats: 3, now: at(NOW_S) });
        expect(l.names(all)).toEqual(["short", "mine"]);
        expect(all.launches[1]?.carriesYield).toBe(true);
        expect(l.heldBack(all)).toEqual(["back", "z"]);
      });

      test("past the entrust time the line goes in its order again: the turn first in line takes the long slot left and the slot", () => {
        const l = line();
        const now = at(YIELDED_S + ENTRUST_S + 1);
        const plan = planLaunches({ ...scene(l), seats: 1, now });
        expect(l.names(plan)).toEqual(["back"]);
        expect(plan.launches[0]?.carriesYield).toBe(true);
        // Exactly the entrust time is still within it.
        const edge = planLaunches({
          ...scene(l),
          seats: 1,
          now: at(YIELDED_S + ENTRUST_S),
        });
        expect(l.names(edge)).toEqual(["short"]);
      });

      test("a slot given back some other way just now, as a restore that backed off, keeps nothing for a short session", () => {
        const l = line();
        const { waiting } = scene(l, { gaveSlotByYield: false });
        expect(entrustedSeats(waiting, at(NOW_S))).toBe(0);
        const plan = planLaunches({
          ...scene(l, { gaveSlotByYield: false }),
          seats: 1,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["back"]);
        expect(entrustedSeats(scene(line()).waiting, at(NOW_S))).toBe(1);
      });

      test("with the short session gone, the slot goes in the line's order, and the turn back over the share still waits", () => {
        const l = line();
        const plan = planLaunches({
          ...scene(l, { short: false }),
          seats: 1,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["mine"]);
        expect(l.heldBack(plan)).toEqual(["back", "z"]);
      });

      test("with the short session gone another short session takes it, and the turn back over the share does not", () => {
        const l = line();
        const { waiting, ...rest } = scene(l, { short: false });
        const plan = planLaunches({
          ...rest,
          waiting: [...waiting, l.waiting("next", "agent:next", NOW_S - 1)],
          seats: 1,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["next"]);
      });

      test("a session that gave its slot back for room a minute ago, no longer read as carrying its yielded turn and ahead in line, does not take it: the short session it was kept for does", () => {
        const l = line();
        const { waiting, ...rest } = scene(l);
        const plan = planLaunches({
          ...rest,
          waiting: [
            ...waiting,
            l.waiting("roomless", "agent:roomless", 2, {
              releasedS: NOW_S - 60,
              returnedForRoom: true,
            }),
          ],
          seats: 1,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["short"]);
      });
    });
  });

  describe("as if a session gave its slot back", () => {
    const HOLD_S = 120;
    const NOW_S = 1_000;
    const vacate = (l: ReturnType<typeof line>, long = false): Vacate => ({
      sessionId: l.id("mine"),
      owner: owner("agent:a"),
      source: CHAT,
      at: at(NOW_S),
      holdMs: HOLD_S * 1_000,
      long,
    });

    test("the slot goes to an owner that then runs the same, not back to the owner that gave it", () => {
      const l = line();
      const planned = planLaunches({
        seats: 10,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:b", 1)],
        waiting: [
          // Its own older work still waits behind the owner it gives way to.
          l.waiting("a2", "agent:a", 0),
          l.waiting("b1", "agent:b", 5),
        ],
        vacate: vacate(l),
      });
      expect(l.names(planned)).toEqual(["b1", "a2", "mine"]);
    });

    test("with no one else waiting the session keeps its slot", () => {
      const l = line();
      const planned = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 1)],
        waiting: [],
        vacate: vacate(l),
      });
      expect(l.names(planned)).toEqual(["mine"]);
    });

    test("an owner that would then run the same and gave a slot back within the hold time is passed over", () => {
      const l = line();
      const planned = planLaunches({
        seats: 10,
        slotLimit: 10,
        owners: [
          facts("agent:a", 2),
          facts("agent:recent", 1, { releasedS: NOW_S - HOLD_S + 1 }),
          facts("agent:before", 1, { releasedS: NOW_S - HOLD_S - 1 }),
          facts("agent:fewer", 0, { releasedS: NOW_S - 1 }),
        ],
        waiting: [
          l.waiting("recent1", "agent:recent", 0),
          l.waiting("before1", "agent:before", 0),
          l.waiting("fewer1", "agent:fewer", 0),
        ],
        vacate: vacate(l),
      });
      expect(l.names(planned)).toEqual(["fewer1", "before1", "mine"]);
    });

    test("the owner's other session is a candidate only once it has waited the hold time", () => {
      const l = line();
      const planned = planLaunches({
        seats: 10,
        slotLimit: 10,
        owners: [facts("agent:a", 1)],
        waiting: [
          l.waiting("waitedLong", "agent:a", NOW_S - HOLD_S),
          l.waiting("justCame", "agent:a", NOW_S - HOLD_S + 1),
        ],
        vacate: vacate(l),
      });
      expect(l.names(planned)).toEqual(["waitedLong", "mine"]);
    });

    test("a long session's slot makes long work the long share held back a candidate", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        longRunning: longShare(10),
        owners: [facts("agent:a", 2), facts("agent:b", 0)],
        waiting: [l.waiting("bLong", "agent:b", 0, { long: true })],
        vacate: vacate(l, true),
      });
      expect(l.names(plan)).toEqual(["bLong"]);
    });

    test("a short session's slot leaves long work the long share holds back where it is", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        longRunning: longShare(10),
        owners: [facts("agent:a", 2), facts("agent:b", 0)],
        waiting: [l.waiting("bLong", "agent:b", 0, { long: true })],
        vacate: vacate(l, false),
      });
      expect(l.names(plan)).toEqual(["mine"]);
      expect(l.heldBack(plan)).toEqual(["bLong"]);
    });
  });
});
