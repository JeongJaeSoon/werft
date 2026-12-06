import { describe, expect, test } from "bun:test";
import { parseSessionId } from "@werft-ai/contracts";
import {
  type QueueSourceKey,
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type OwnerFacts,
  ownerShare,
  planLaunches,
  SEAT_RULES,
  type Vacate,
  type WaitingSession,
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
      extra: { source?: QueueSourceKey; releasedS?: number } = {},
    ): WaitingSession => ({
      sessionId: id(name),
      owner: owner(who),
      source: extra.source ?? CHAT,
      since: at(sinceS),
      releasedAt: extra.releasedS === undefined ? null : at(extra.releasedS),
    }),
    names: (planned: { sessionId: string }[]) =>
      planned.map((p) => names.get(p.sessionId) ?? p.sessionId),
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
  test("the seat rules' defaults: a person's tie moves 120 s earlier, a share is 10% of the slots and never under one, a slot is held 120 s", () => {
    expect(SEAT_RULES).toEqual({
      humanTieAdvanceMs: 120_000,
      ownerSharePercent: 10,
      slotHoldSec: 120,
    });
    expect([0, 1, 10, 19, 20, 2_000].map((slots) => ownerShare(slots))).toEqual(
      [1, 1, 1, 1, 2, 200],
    );
    // The installation's own share, when it saved one.
    expect(ownerShare(20, 50)).toBe(10);
    expect(ownerShare(3, 1)).toBe(1);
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

  test("a pick past its owner's share is marked borrowed; every pick counts as one more run", () => {
    const l = line();
    const slotsForShareOfOne = 100 / SEAT_RULES.ownerSharePercent;
    expect(ownerShare(slotsForShareOfOne)).toBe(1);
    const planned = planLaunches({
      seats: 10,
      slotLimit: slotsForShareOfOne,
      owners: [facts("agent:a", 0), facts("agent:b", 1)],
      waiting: [
        l.waiting("a1", "agent:a", 0),
        l.waiting("a2", "agent:a", 1),
        l.waiting("b1", "agent:b", 2),
      ],
    });
    expect(planned.map((p) => [l.names([p])[0], p.borrowed])).toEqual([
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

  describe("as if a session gave its slot back", () => {
    const HOLD_S = 120;
    const NOW_S = 1_000;
    const vacate = (l: ReturnType<typeof line>): Vacate => ({
      sessionId: l.id("mine"),
      owner: owner("agent:a"),
      source: CHAT,
      at: at(NOW_S),
      holdMs: HOLD_S * 1_000,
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
  });
});
