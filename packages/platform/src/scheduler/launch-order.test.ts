import { describe, expect, test } from "bun:test";
import {
  parseSessionId,
  TURN_YIELD_ENABLED_DEFAULT,
} from "@werft-ai/contracts";
import {
  type QueueSourceKey,
  queueKeysOf,
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  entrustedSeats,
  isPerson,
  type LaunchPlan,
  launchForPerson,
  lineOrderOf,
  type OwnerFacts,
  ownerThreshold,
  planLaunches,
  SEAT_RULES,
  startedWithNoOneWaiting,
  type Vacate,
  type WaitingSession,
} from "./launch-order.ts";

describe("startedWithNoOneWaiting", () => {
  test("a bot's turn and a turn a wait woke stand as long work; a person's, a key's and the agent's other turns do not", () => {
    const wait = { method: "wait", wait_id: crypto.randomUUID(), root: {} };
    expect(
      [
        { requesterKind: "slack_bot", requesterAuth: null },
        { requesterKind: "agent", requesterAuth: wait },
        { requesterKind: "agent", requesterAuth: { method: "follow_up" } },
        { requesterKind: "user", requesterAuth: null },
        { requesterKind: "api_key", requesterAuth: { method: "service_key" } },
        { requesterKind: "agent", requesterAuth: { method: "push_decision" } },
        { requesterKind: null, requesterAuth: "wait" },
      ].map(startedWithNoOneWaiting),
    ).toEqual([true, true, true, false, false, false, false]);
  });
});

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
        awaitedByPerson?: boolean;
      } = {},
    ): WaitingSession => ({
      sessionId: id(name),
      owner: owner(who),
      source: extra.source ?? CHAT,
      since: at(sinceS),
      releasedAt: extra.releasedS === undefined ? null : at(extra.releasedS),
      waitedMs: 0,
      long: extra.long ?? false,
      ...(extra.carriesYield ? { carriesYield: true } : {}),
      ...(extra.gaveSlotByYield ? { gaveSlotByYield: true } : {}),
      ...(extra.returnedForRoom ? { returnedForRoom: true } : {}),
      ...(extra.awaitedByPerson ? { awaitedByPerson: true } : {}),
    }),
    name: (sessionId: string) => names.get(sessionId) ?? sessionId,
    names: (plan: LaunchPlan) =>
      plan.launches.map((p) => names.get(p.sessionId) ?? p.sessionId),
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
  test("the seat rules' defaults: a person's tie moves 120 s earlier, an owner runs many from 10% of the slots and never under one, a slot is held 120 s, long work is a last turn that ran 300 s within a day, a short session asks a yield after 10 s, a session that yielded stands behind for 30 min, a yielded slot is kept for its short session 30 s, a seat handover nobody was told of counts as coming for 120 s, and a seat kept for a person opens to any session that waited 5 min", () => {
    expect(SEAT_RULES).toEqual({
      humanTieAdvanceMs: 120_000,
      ownerSharePercent: 10,
      slotHoldSec: 120,
      longTurnSec: 300,
      longWorkWindowSec: 86_400,
      // Not settled yet: read by name, so a change moves no test.
      turnYieldEnabled: TURN_YIELD_ENABLED_DEFAULT,
      yieldAskAfterWaitMs: 10_000,
      yieldedRecentlyMs: 1_800_000,
      yieldEntrustMs: 30_000,
      handoverUntoldMs: 120_000,
      personSeatOpensAfterMs: 300_000,
    });
    expect(
      [0, 1, 10, 19, 20, 2_000].map((slots) => ownerThreshold(slots)),
    ).toEqual([1, 1, 1, 1, 2, 200]);
    // The installation's own percent, when it saved one.
    expect(ownerThreshold(20, 50)).toBe(10);
    expect(ownerThreshold(3, 1)).toBe(1);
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

  describe("short work goes first; long work waits only behind it", () => {
    const SLOTS = 10;

    test("ten slots, long work holds seven and no short session waits: the three free slots go to three long sessions, long work in all ten", () => {
      const l = line();
      const plan = planLaunches({
        seats: 3,
        slotLimit: SLOTS,
        // The seven held slots are long work: 70% of the ten.
        owners: [facts("agent:held", 7)],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("long2", "agent:b", 1, { long: true }),
          l.waiting("long3", "agent:c", 2, { long: true }),
        ],
      });
      expect(l.names(plan)).toEqual(["long1", "long2", "long3"]);
    });

    test("one free slot, long work first in line and a short session behind it: the short session takes the slot", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: SLOTS,
        owners: [],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("short1", "agent:b", 5),
        ],
      });
      expect(l.names(plan)).toEqual(["short1"]);
    });

    test("two free slots and the same line: the short session first, and the long session takes the slot it leaves", () => {
      const l = line();
      const plan = planLaunches({
        seats: 2,
        slotLimit: SLOTS,
        owners: [],
        waiting: [
          l.waiting("long1", "agent:a", 0, { long: true }),
          l.waiting("short1", "agent:b", 5),
        ],
      });
      expect(l.names(plan)).toEqual(["short1", "long1"]);
      expect(plan.launches).toEqual([
        {
          sessionId: l.id("short1"),
          owner: owner("agent:b"),
          source: CHAT,
          ownerRunsMany: false,
        },
        {
          sessionId: l.id("long1"),
          owner: owner("agent:a"),
          source: CHAT,
          ownerRunsMany: false,
        },
      ]);
    });

    test("an owner's long session waits behind its own short session and another owner's, and holds neither up", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        owners: [],
        waiting: [
          l.waiting("aLong", "agent:a", 0, { long: true }),
          l.waiting("aShort", "agent:a", 5),
          l.waiting("bShort", "agent:b", 10),
        ],
      });
      expect(l.names(plan)).toEqual(["aShort", "bShort", "aLong"]);
    });

    test("a person's short turn goes ahead of long work, and among long work the owner running fewest goes first", () => {
      const l = line();
      const plan = planLaunches({
        seats: SLOTS,
        slotLimit: SLOTS,
        owners: [facts("agent:busy", 2), facts("agent:idle", 0)],
        waiting: [
          l.waiting("busyLong", "agent:busy", 0, { long: true }),
          l.waiting("idleLong", "agent:idle", 50, { long: true }),
          l.waiting("person", "user:p", 500),
        ],
      });
      expect(l.names(plan)).toEqual(["person", "idleLong", "busyLong"]);
    });

    describe("a session back to carry a yielded turn on waits behind short work and ahead of other long work", () => {
      const carried = { long: true, carriesYield: true };

      test("the line's order: short work 0, a session carrying a yielded turn on 1 whether or not it reads as long, other long work 2", () => {
        expect(lineOrderOf({ long: false })).toBe(0);
        expect(lineOrderOf({ long: false, carriesYield: false })).toBe(0);
        expect(lineOrderOf({ long: false, carriesYield: true })).toBe(1);
        expect(lineOrderOf({ long: true, carriesYield: true })).toBe(1);
        expect(lineOrderOf({ long: true })).toBe(2);
        expect(lineOrderOf({ long: true, carriesYield: false })).toBe(2);
      });

      test("a session that gave its slot back for room is 3 while marked, short, long or carrying a turn on, and its own order once the mark is gone", () => {
        for (const long of [true, false]) {
          for (const carriesYield of [true, false]) {
            expect(
              lineOrderOf({ long, carriesYield, returnedForRoom: true }),
            ).toBe(3);
            expect(
              lineOrderOf({ long, carriesYield, returnedForRoom: false }),
            ).toBe(lineOrderOf({ long, carriesYield }));
          }
        }
      });

      test("no one else is in line: it comes back into the free slot, however much long work runs", () => {
        const l = line();
        const plan = planLaunches({
          seats: 1,
          slotLimit: 2,
          owners: [facts("agent:held", 1)],
          waiting: [l.waiting("back", "agent:a", 0, carried)],
        });
        expect(plan.launches).toEqual([
          {
            sessionId: l.id("back"),
            owner: owner("agent:a"),
            source: CHAT,
            ownerRunsMany: false,
          },
        ]);
      });

      test("a short session behind it in line takes the one free slot, and with two free it comes back second", () => {
        const l = line();
        const waiting = [
          l.waiting("back", "agent:a", 0, carried),
          l.waiting("short", "agent:b", 5),
        ];
        const one = planLaunches({
          seats: 1,
          slotLimit: SLOTS,
          owners: [],
          waiting,
        });
        expect(l.names(one)).toEqual(["short"]);
        const two = planLaunches({
          seats: 2,
          slotLimit: SLOTS,
          owners: [],
          waiting,
        });
        expect(l.names(two)).toEqual(["short", "back"]);
      });

      test("the turn it carries on ran long though its session did not: it still waits behind the short session", () => {
        const l = line();
        const plan = planLaunches({
          seats: 1,
          slotLimit: SLOTS,
          owners: [],
          waiting: [
            l.waiting("back", "agent:a", 0, { carriesYield: true }),
            l.waiting("short", "agent:b", 5),
          ],
        });
        expect(l.names(plan)).toEqual(["short"]);
      });

      test("a person's turn in line takes the free slot ahead of it", () => {
        const l = line();
        const plan = planLaunches({
          seats: 1,
          slotLimit: SLOTS,
          owners: [],
          waiting: [
            l.waiting("back", "agent:a", 0, carried),
            l.waiting("person", "user:p", 500),
          ],
        });
        expect(l.names(plan)).toEqual(["person"]);
      });

      test("only new long work is in line, first in line and its owner running fewer: it takes the one free slot, and the long work the slot after", () => {
        const l = line();
        const scene = {
          slotLimit: SLOTS,
          owners: [facts("agent:busy", 3), facts("agent:idle", 0)],
          waiting: [
            l.waiting("long", "agent:idle", 0, { long: true }),
            l.waiting("back", "agent:busy", 500, carried),
          ],
        };
        expect(l.names(planLaunches({ ...scene, seats: 1 }))).toEqual(["back"]);
        expect(l.names(planLaunches({ ...scene, seats: 2 }))).toEqual([
          "back",
          "long",
        ]);
      });

      test("a short session, two coming back and new long work, the long work first in line: the short session, the two coming back in the line's order, then the long work", () => {
        const l = line();
        const plan = planLaunches({
          seats: SLOTS,
          slotLimit: SLOTS,
          owners: [],
          waiting: [
            l.waiting("long", "agent:l", 0, { long: true }),
            l.waiting("back2", "agent:b2", 20, carried),
            l.waiting("back1", "agent:b1", 10, carried),
            l.waiting("short", "agent:s", 500),
          ],
        });
        expect(l.names(plan)).toEqual(["short", "back1", "back2", "long"]);
      });

      test("one owner's source holds new long work first in line and a session coming back: the one coming back goes first", () => {
        const l = line();
        const plan = planLaunches({
          seats: 1,
          slotLimit: SLOTS,
          owners: [],
          waiting: [
            l.waiting("long", "agent:a", 0, { long: true }),
            l.waiting("back", "agent:a", 500, carried),
          ],
        });
        expect(l.names(plan)).toEqual(["back"]);
      });

      test("eight carry yielded turns on and ten slots are free: all eight come back, first in line first", () => {
        const l = line();
        const plan = planLaunches({
          seats: SLOTS,
          slotLimit: SLOTS,
          owners: [],
          waiting: Array.from({ length: 8 }, (_, index) =>
            l.waiting(`y${index}`, `agent:y${index}`, index, carried),
          ),
        });
        expect(l.names(plan)).toEqual([
          "y0",
          "y1",
          "y2",
          "y3",
          "y4",
          "y5",
          "y6",
          "y7",
        ]);
      });
    });

    describe("a slot a turn yielded is kept for the short session it was asked for", () => {
      const NOW_S = 1_000;
      const YIELDED_S = NOW_S - 5;
      const ENTRUST_S = SEAT_RULES.yieldEntrustMs / 1_000;
      const carried = { long: true, carriesYield: true };
      // `mine` yielded five seconds ago for `short`, which came a second
      // ago. `roomless` is short work that gave its slot back for room a
      // minute ago: ahead of `short` in line, it asked for no yield, and
      // while marked it stands behind the whole line.
      const scene = (
        l: ReturnType<typeof line>,
        over: { gaveSlotByYield?: boolean; short?: boolean } = {},
      ) => ({
        slotLimit: SLOTS,
        owners: [],
        waiting: [
          l.waiting("back", "agent:back", 0, { ...carried, releasedS: 0 }),
          l.waiting("mine", "agent:me", YIELDED_S, {
            ...carried,
            releasedS: YIELDED_S,
            gaveSlotByYield: over.gaveSlotByYield ?? true,
          }),
          l.waiting("z", "agent:z", 10, { long: true }),
          l.waiting("roomless", "agent:roomless", 2, {
            releasedS: NOW_S - 60,
            returnedForRoom: true,
          }),
          ...(over.short === false
            ? []
            : [l.waiting("short", "agent:short", NOW_S - 1)]),
        ],
      });

      test("the short session takes it, not the one that gave its slot back for room and is ahead in line; the slots after go by the line: the two coming back, new long work, then that one", () => {
        const l = line();
        const one = planLaunches({ ...scene(l), seats: 1, now: at(NOW_S) });
        expect(l.names(one)).toEqual(["short"]);

        const all = planLaunches({ ...scene(l), seats: 5, now: at(NOW_S) });
        expect(l.names(all)).toEqual([
          "short",
          "back",
          "mine",
          "z",
          "roomless",
        ]);
      });

      test("past the entrust time the short session still goes ahead of the one that gave its slot back for room; exactly the entrust time is still within it", () => {
        const l = line();
        const now = at(YIELDED_S + ENTRUST_S + 1);
        const plan = planLaunches({ ...scene(l), seats: 1, now });
        expect(l.names(plan)).toEqual(["short"]);
        const edge = planLaunches({
          ...scene(l),
          seats: 1,
          now: at(YIELDED_S + ENTRUST_S),
        });
        expect(l.names(edge)).toEqual(["short"]);
      });

      test("a slot given back some other way just now, as a restore that backed off, keeps nothing for a short session; the line still puts the short session ahead", () => {
        const l = line();
        const { waiting } = scene(l, { gaveSlotByYield: false });
        expect(entrustedSeats(waiting, at(NOW_S))).toBe(0);
        const plan = planLaunches({
          ...scene(l, { gaveSlotByYield: false }),
          seats: 1,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["short"]);
        expect(entrustedSeats(scene(line()).waiting, at(NOW_S))).toBe(1);
      });

      test("with the short session gone, the slots go to the two coming back, and the one that gave its slot back for room waits behind them", () => {
        const l = line();
        const plan = planLaunches({
          ...scene(l, { short: false }),
          seats: 2,
          now: at(NOW_S),
        });
        expect(l.names(plan)).toEqual(["back", "mine"]);
      });
    });

    describe("a session whose Pod found no node gave its slot back: while marked it stands behind the whole line, so it does not take that slot back from long work", () => {
      const NOW_S = 10_000;
      // X's Pod never places; it gave its slot back a second ago. L is
      // another owner's long work, an hour in line.
      const x = (
        l: ReturnType<typeof line>,
        extra: Parameters<ReturnType<typeof line>["waiting"]>[3] = {},
      ) =>
        l.waiting("x", "agent:x", NOW_S - 7_200, {
          releasedS: NOW_S - 1,
          ...extra,
        });
      const long = (
        l: ReturnType<typeof line>,
        extra: Parameters<ReturnType<typeof line>["waiting"]>[3] = {},
      ) => l.waiting("l", "agent:l", NOW_S - 3_600, { long: true, ...extra });
      const pick = (
        l: ReturnType<typeof line>,
        waiting: WaitingSession[],
        seats = 1,
        slotLimit = 1,
        owners: OwnerFacts[] = [],
      ) =>
        l.names(
          planLaunches({ seats, slotLimit, owners, waiting, now: at(NOW_S) }),
        );

      test("one slot, X short and marked: L takes it", () => {
        const l = line();
        expect(pick(l, [x(l, { returnedForRoom: true }), long(l)])).toEqual([
          "l",
        ]);
      });

      test("one slot, X long and marked: L takes it", () => {
        const l = line();
        expect(
          pick(l, [x(l, { long: true, returnedForRoom: true }), long(l)]),
        ).toEqual(["l"]);
      });

      test("one slot of three, X long and marked, L's owner already running one: L still takes it", () => {
        const l = line();
        expect(
          pick(
            l,
            [x(l, { long: true, returnedForRoom: true }), long(l)],
            1,
            3,
            [facts("agent:l", 1)],
          ),
        ).toEqual(["l"]);
      });

      test("one slot, X long and marked, L gave a slot back after X did: L still takes it", () => {
        const l = line();
        expect(
          pick(l, [
            x(l, { long: true, returnedForRoom: true, releasedS: NOW_S - 60 }),
            long(l, { releasedS: NOW_S - 1 }),
          ]),
        ).toEqual(["l"]);
      });

      test("one slot, the mark gone, X short: X is ahead of L again", () => {
        const l = line();
        expect(pick(l, [x(l, { releasedS: NOW_S - 1_000 }), long(l)])).toEqual([
          "x",
        ]);
      });

      test("one slot, the mark gone, X carrying a yielded turn on: X is ahead of L again", () => {
        const l = line();
        expect(
          pick(l, [
            x(l, {
              long: true,
              carriesYield: true,
              releasedS: NOW_S - 1_000,
            }),
            long(l),
          ]),
        ).toEqual(["x"]);
      });

      test("one slot, X marked and alone in line: it takes the free slot", () => {
        const l = line();
        expect(pick(l, [x(l, { returnedForRoom: true })])).toEqual(["x"]);
      });

      test("two slots, X short and marked, and L: both launch, L first", () => {
        const l = line();
        expect(
          pick(l, [x(l, { returnedForRoom: true }), long(l)], 2, 2),
        ).toEqual(["l", "x"]);
      });

      test("two slots, two short sessions marked, and L: L takes one, and one marked session the other", () => {
        const l = line();
        const plan = pick(
          l,
          [
            x(l, { returnedForRoom: true }),
            l.waiting("x2", "agent:x2", NOW_S - 7_200, {
              releasedS: NOW_S - 1,
              returnedForRoom: true,
            }),
            long(l),
          ],
          2,
          2,
        );
        expect(plan).toHaveLength(2);
        expect(plan[0]).toBe("l");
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

    test("a long session's slot goes to long work in line, by the line's order", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:b", 0)],
        waiting: [l.waiting("bLong", "agent:b", 0, { long: true })],
        vacate: vacate(l, true),
      });
      expect(l.names(plan)).toEqual(["bLong"]);
    });

    test("a long session's slot goes to a session coming back, ahead of long work that waited longer and whose owner runs fewer", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:b", 0), facts("agent:c", 3)],
        waiting: [
          l.waiting("bLong", "agent:b", 0, { long: true }),
          l.waiting("cBack", "agent:c", 500, {
            long: true,
            carriesYield: true,
          }),
        ],
        vacate: vacate(l, true),
      });
      expect(l.names(plan)).toEqual(["cBack"]);
    });

    test("a short session keeps its slot from a session coming back", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:c", 0)],
        waiting: [
          l.waiting("cBack", "agent:c", 0, { long: true, carriesYield: true }),
        ],
        vacate: vacate(l, false),
      });
      expect(l.names(plan)).toEqual(["mine"]);
    });

    test("a long session's slot goes to a short session ahead of long work that waited longer", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:b", 0), facts("agent:c", 1)],
        waiting: [
          l.waiting("bLong", "agent:b", 0, { long: true }),
          l.waiting("cShort", "agent:c", 500),
        ],
        vacate: vacate(l, true),
      });
      expect(l.names(plan)).toEqual(["cShort"]);
    });

    test("a short session keeps its slot from long work in line, whoever runs fewer", () => {
      const l = line();
      const plan = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners: [facts("agent:a", 2), facts("agent:b", 0)],
        waiting: [l.waiting("bLong", "agent:b", 0, { long: true })],
        vacate: vacate(l, false),
      });
      expect(l.names(plan)).toEqual(["mine"]);
    });
  });
});

describe("the first seats go to sessions a person waits on", () => {
  const marked = { awaitedByPerson: true };
  // By the line alone the agent's key session goes first: its owner runs
  // none, the person runs two.
  const scene = (l: ReturnType<typeof line>) => ({
    slotLimit: 10,
    owners: [facts("agent:a", 0), facts("user:p1", 2)],
    waiting: [
      l.waiting("key", "agent:a", 0, { source: KEY }),
      l.waiting("person", "user:p1", 50, marked),
    ],
  });

  test("a person's session takes the first seat, though the line puts an agent's key session ahead; the seat after goes by the line", () => {
    const l = line();
    expect(l.names(planLaunches({ ...scene(l), seats: 2 }))).toEqual([
      "key",
      "person",
    ]);
    const plan = planLaunches({ ...scene(l), seats: 2, personFirst: 1 });
    expect(l.names(plan)).toEqual(["person", "key"]);
  });

  test("with no person waiting the seats go by the line: none is kept empty", () => {
    const l = line();
    const waiting = [
      l.waiting("key", "agent:a", 0, { source: KEY }),
      l.waiting("routine", "agent:b", 10, { long: true }),
    ];
    const plan = planLaunches({
      seats: 2,
      slotLimit: 10,
      owners: [],
      waiting,
      personFirst: 2,
    });
    expect(l.names(plan)).toEqual(["key", "routine"]);
  });

  test("among the sessions a person waits on, short work goes before long work, and one that gave its slot back for room just now is passed over", () => {
    const l = line();
    // Each person runs one and the agent none: the line puts the key first.
    const owners = ["user:p1", "user:p2", "user:p3"].map((who) =>
      facts(who, 1),
    );
    const plan = planLaunches({
      seats: 1,
      slotLimit: 10,
      owners,
      waiting: [
        l.waiting("key", "agent:a", 0),
        l.waiting("roomless", "user:p1", 5, {
          ...marked,
          returnedForRoom: true,
        }),
        l.waiting("long", "user:p2", 10, { ...marked, long: true }),
        l.waiting("short", "user:p3", 20, marked),
      ],
      personFirst: 1,
    });
    expect(l.names(plan)).toEqual(["short"]);
    const onlyRoomless = planLaunches({
      seats: 1,
      slotLimit: 10,
      owners,
      waiting: [
        l.waiting("key", "agent:a", 0),
        l.waiting("roomless", "user:p1", 5, {
          ...marked,
          returnedForRoom: true,
        }),
      ],
      personFirst: 1,
    });
    expect(l.names(onlyRoomless)).toEqual(["key"]);
  });

  test("the seats a yield entrusted go first, the person's after them", () => {
    const l = line();
    const plan = planLaunches({
      seats: 3,
      slotLimit: 10,
      owners: [],
      waiting: [
        l.waiting("long", "agent:a", 0, { long: true }),
        l.waiting("person", "user:p1", 10, { ...marked, long: true }),
        l.waiting("short", "agent:b", 20),
      ],
      entrusted: 1,
      personFirst: 1,
    });
    expect(l.names(plan)).toEqual(["short", "person", "long"]);
  });

  test("a session nobody is marked as waiting on stands behind a marked one for the person's seat until it waited 5 min, and from then on takes it by the line", () => {
    const l = line();
    const plan = (waitedS: number) =>
      l.names(
        planLaunches({
          seats: 1,
          slotLimit: 10,
          owners: [],
          waiting: [
            {
              ...l.waiting("routine", "agent:r", 0),
              waitedMs: waitedS * 1_000,
            },
            l.waiting("person", "user:p1", 290, marked),
          ],
          personFirst: 1,
        }),
      );
    expect(plan(299)).toEqual(["person"]);
    expect(plan(300)).toEqual(["routine"]);
  });

  test("a session that gave its slot back for room is given no person's seat for the 5 min it waited: with no one else to take it, the seat goes by the line", () => {
    const l = line();
    const plan = planLaunches({
      seats: 1,
      slotLimit: 10,
      owners: [],
      waiting: [
        {
          ...l.waiting("roomless", "agent:r", 0, { returnedForRoom: true }),
          waitedMs: 600_000,
        },
        // Came later, and nobody is marked as waiting on it.
        { ...l.waiting("key", "agent:k", 500), waitedMs: 100_000 },
      ],
      personFirst: 1,
    });
    expect(l.names(plan)).toEqual(["key"]);
  });

  test("with marked sessions arriving at every pass for one person's seat, a session nobody marked launches within 5 min of passes", () => {
    const l = line();
    const PASS_S = 10;
    const routine = l.waiting("routine", "agent:routine", 0);
    let inLine: WaitingSession[] = [];
    const owners: OwnerFacts[] = [];
    let launchedAt: number | null = null;
    for (let pass = 0; pass < 100 && launchedAt === null; pass += 1) {
      const nowS = pass * PASS_S;
      // One or two people arrive each pass: more than the one seat takes.
      for (let n = 0; n <= pass % 2; n += 1) {
        inLine.push(
          l.waiting(`p${pass}-${n}`, `user:p${pass}-${n}`, nowS, marked),
        );
      }
      const waitedMs = (w: WaitingSession) =>
        nowS * 1_000 - (w.since.getTime() - T0);
      const { launches } = planLaunches({
        seats: 1,
        slotLimit: 10,
        owners,
        waiting: [routine, ...inLine].map((w) => ({
          ...w,
          waitedMs: waitedMs(w),
        })),
        now: at(nowS),
        personFirst: 1,
      });
      const [launch] = launches;
      if (launch === undefined) throw new Error("a seat went unused");
      if (launch.sessionId === routine.sessionId) {
        launchedAt = pass;
      } else {
        inLine = inLine.filter((w) => w.sessionId !== launch.sessionId);
        owners.push(facts(launch.owner, 1));
      }
    }
    // Written out, not read from SEAT_RULES (the defaults test pins it), so
    // a rule turned off cannot move the bound with it.
    expect(launchedAt).not.toBeNull();
    expect(launchedAt ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
      (5 * 60) / PASS_S + 1,
    );
  });

  const ownerArb = fc.constantFrom("user:p1", "user:p2", "agent:a", "agent:b");
  const sceneArb = fc.record({
    waiting: fc.array(
      fc.record({
        owner: ownerArb,
        key: fc.boolean(),
        sinceS: fc.integer({ min: 0, max: 600 }),
        releasedS: fc.option(fc.integer({ min: 0, max: 600 }), {
          nil: undefined,
        }),
        long: fc.boolean(),
        carriesYield: fc.boolean(),
        returnedForRoom: fc.boolean(),
        awaitedByPerson: fc.boolean(),
      }),
      { maxLength: 12 },
    ),
    running: fc.array(fc.tuple(ownerArb, fc.integer({ min: 0, max: 3 })), {
      maxLength: 4,
    }),
    seats: fc.integer({ min: 0, max: 14 }),
    entrusted: fc.integer({ min: 0, max: 3 }),
    personFirst: fc.integer({ min: 0, max: 6 }),
  });

  test("any line: as many launches as seats and sessions allow, none twice; the person's seats take a person's session while one is left; with no person waiting, or no person's seat, the order is the line's", () => {
    let personSeats = 0;
    assertProperty(
      fc.property(sceneArb, (s) => {
        const l = line();
        const waiting = s.waiting.map((w, index) =>
          l.waiting(`s${index}`, w.owner, w.sinceS, {
            ...(w.key ? { source: KEY } : {}),
            ...(w.releasedS === undefined ? {} : { releasedS: w.releasedS }),
            long: w.long,
            carriesYield: w.carriesYield,
            returnedForRoom: w.returnedForRoom,
            awaitedByPerson: w.awaitedByPerson,
          }),
        );
        const base = {
          seats: s.seats,
          slotLimit: 10,
          owners: [...new Map(s.running).entries()].map(([who, n]) =>
            facts(who, n),
          ),
          entrusted: s.entrusted,
        };
        const plan = planLaunches({
          ...base,
          waiting,
          personFirst: s.personFirst,
        });
        const ids = plan.launches.map((p) => p.sessionId);

        expect(ids.length).toBe(Math.min(s.seats, waiting.length));
        expect(new Set(ids).size).toBe(ids.length);

        const left = new Set(
          waiting
            .filter(
              (w) => w.awaitedByPerson === true && w.returnedForRoom !== true,
            )
            .map((w) => w.sessionId),
        );
        for (const [seat, id] of ids.entries()) {
          const personSeat =
            seat >= s.entrusted && seat < s.entrusted + s.personFirst;
          if (personSeat && left.size > 0) {
            personSeats += 1;
            expect(left.has(id)).toBe(true);
          }
          left.delete(id);
        }

        expect(planLaunches({ ...base, waiting, personFirst: 0 })).toEqual(
          planLaunches({ ...base, waiting }),
        );
        const unmarked = waiting.map((w) => ({ ...w, awaitedByPerson: false }));
        expect(
          planLaunches({
            ...base,
            waiting: unmarked,
            personFirst: s.personFirst,
          }),
        ).toEqual(planLaunches({ ...base, waiting: unmarked }));
      }),
      { runs: 500 },
    );
    // The values must reach seats a person's session takes, not only
    // empty lines.
    expect(personSeats).toBeGreaterThan(100);
  });
});

describe("a launch for a person's work", () => {
  test("is the line's own isPerson for any owner, and a person's when no owner was kept", () => {
    assertProperty(
      fc.property(
        fc.constantFrom("user", "agent", "key", "session"),
        fc.uuid(),
        (kind, id) => {
          const key = owner(`${kind}:${id}`);
          expect(launchForPerson(key)).toBe(isPerson(key));
        },
      ),
    );
    expect(launchForPerson(null)).toBe(true);
    expect(launchForPerson(undefined)).toBe(true);
  });

  test("a person's turn is; a routine's, a bot's, the agent's own, a key's and a session's own are background work", () => {
    const sessionId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const keysOf = (requesterKind: string | null, requesterId: string | null) =>
      queueKeysOf({
        requesterAuth: null,
        requesterId,
        requesterKind,
        sessionAgentId: agentId,
        sessionId,
      }).owner;
    expect(launchForPerson(keysOf("user", crypto.randomUUID()))).toBe(true);
    for (const background of [
      keysOf("routine", crypto.randomUUID()),
      keysOf("slack_bot", crypto.randomUUID()),
      keysOf("agent", agentId),
      owner(`key:${crypto.randomUUID()}`),
      owner(`session:${sessionId}`),
    ]) {
      expect([background, launchForPerson(background)]).toEqual([
        background,
        false,
      ]);
    }
  });
});
