import { describe, expect, test } from "bun:test";
import { parseSessionId } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type OwnerFacts,
  ownerThreshold,
  SEAT_RULES,
  type WaitingSession,
} from "./launch-order.ts";
import {
  holdSecondsFor,
  returnsSlotAtTurnEnd,
  type TurnEndFacts,
} from "./turn-end-return.ts";

const T0 = Date.parse("2026-12-06T00:00:00Z");
const NOW_S = 10_000;
const at = (seconds: number) => new Date(T0 + seconds * 1_000);
const HOLD_S = SEAT_RULES.slotHoldSec;
const HOLD_MS = HOLD_S * 1_000;
/** Ten slots at the default percent: an owner runs many from one slot. */
const SLOTS = 100 / SEAT_RULES.ownerSharePercent;
const owner = (key: string) => queueOwnerKeySchema.parse(key);
const CHAT = queueSourceKeySchema.parse("chat");

const MINE = parseSessionId(crypto.randomUUID());
const ME = owner("agent:me");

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

/** A session waiting since `sinceS` seconds before now. */
const waits = (who: string, waitedS: number, long = false): WaitingSession => ({
  sessionId: parseSessionId(crypto.randomUUID()),
  owner: owner(who),
  source: CHAT,
  since: at(NOW_S - waitedS),
  releasedAt: null,
  waitedMs: waitedS * 1_000,
  long,
});

/** Every slot taken, the slot held the hold time, a checkpoint covers it. */
const asked = (over: Partial<TurnEndFacts>): TurnEndFacts => ({
  slotLimit: SLOTS,
  ownerSharePercent: SEAT_RULES.ownerSharePercent,
  free: 0,
  returning: 0,
  owners: [],
  waiting: [],
  session: { sessionId: MINE, owner: ME, source: CHAT, long: false },
  heldMs: HOLD_MS,
  holdMs: HOLD_MS,
  now: at(NOW_S),
  covered: true,
  ...over,
});

describe("returnsSlotAtTurnEnd", () => {
  test("the hold time is the installation's setting as it is", () => {
    expect(holdSecondsFor({ slotHoldSec: SEAT_RULES.slotHoldSec })).toBe(
      SEAT_RULES.slotHoldSec,
    );
    expect(holdSecondsFor({ slotHoldSec: 0 })).toBe(0);
  });

  test("a worker of an owner running many hands its slot back at once when an owner running fewer would be picked", () => {
    expect(ownerThreshold(SLOTS)).toBe(1);
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
          heldMs: 0,
        }),
      ),
    ).toBe(true);
  });

  test("a session that held its slot past the hold time hands it back when another owner would be picked", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
        }),
      ),
    ).toBe(true);
  });

  test("a session that held its slot past the hold time hands it back to its owner's session that waited the hold time", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1)],
          waiting: [waits("agent:me", HOLD_S)],
        }),
      ),
    ).toBe(true);
  });

  test("with a slot free for everyone ahead the next turn is handed over", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          free: 1,
          owners: [runs("agent:me", 1), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
        }),
      ),
    ).toBe(false);
  });

  test("its owner's other session that waited less than the hold time takes no slot from it", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1)],
          waiting: [waits("agent:me", HOLD_S - 1)],
        }),
      ),
    ).toBe(false);
  });

  test("a session running few that held its slot less than the hold time keeps it", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1), runs("agent:new", 0)],
          waiting: [waits("agent:new", HOLD_S * 10)],
          heldMs: HOLD_MS - 1,
        }),
      ),
    ).toBe(false);
  });

  test("owners running as many or more take no slot from it", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [
            runs("agent:me", 1),
            runs("agent:same", 1),
            runs("agent:more", 2),
          ],
          waiting: [
            waits("agent:same", HOLD_S * 10),
            waits("agent:more", HOLD_S * 10),
          ],
        }),
      ),
    ).toBe(false);
  });

  test("no more slots are handed back than sessions ahead in line are left without one", () => {
    const owners = [
      runs("agent:me", 1),
      runs("agent:new", 0),
      runs("agent:newer", 0),
    ];
    // One ahead, and a slot already on its way back for it.
    expect(
      returnsSlotAtTurnEnd(
        asked({ returning: 1, owners, waiting: [waits("agent:new", 5)] }),
      ),
    ).toBe(false);
    // Two ahead and one slot coming: the second is still left without one.
    expect(
      returnsSlotAtTurnEnd(
        asked({
          returning: 1,
          owners,
          waiting: [waits("agent:new", 5), waits("agent:newer", 4)],
        }),
      ),
    ).toBe(true);
  });

  test("a worker whose last turn no checkpoint covers is not asked to hand back", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
          covered: false,
        }),
      ),
    ).toBe(false);
  });

  test("two owners running the same do not trade a slot within the hold time", () => {
    const traded = (releasedAgoS: number) =>
      returnsSlotAtTurnEnd(
        asked({
          owners: [
            runs("agent:me", 2),
            runs("agent:peer", 1, NOW_S - releasedAgoS),
          ],
          waiting: [waits("agent:peer", HOLD_S * 10)],
        }),
      );
    // The peer gave a slot back inside the hold time: taking this one would
    // only pass the same slot to and fro.
    expect(traded(HOLD_S - 1)).toBe(false);
    expect(traded(HOLD_S + 1)).toBe(true);
  });

  test("a hold time of zero recontests at every turn's end", () => {
    expect(
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
          heldMs: 0,
          holdMs: 0,
        }),
      ),
    ).toBe(true);
  });

  test("running many and under the hold time, a slot goes only to another owner running fewer", () => {
    // Four slots at the default percent: an owner runs many from one slot.
    expect(ownerThreshold(4)).toBe(1);
    const handsBack = (otherRuns: number) =>
      returnsSlotAtTurnEnd(
        asked({
          slotLimit: 4,
          owners: [runs("agent:me", 3), runs("agent:other", otherRuns)],
          waiting: [waits("agent:other", 1)],
          heldMs: HOLD_MS - 1,
        }),
      );
    // The other owner runs one too: it runs many as well.
    expect(handsBack(1)).toBe(false);
    expect(handsBack(0)).toBe(true);
  });

  test("the installation's own percent is the one a turn's end judges by", () => {
    const handsBack = (ownerSharePercent: number) =>
      returnsSlotAtTurnEnd(
        asked({
          ownerSharePercent,
          owners: [runs("agent:me", 2), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1)],
          heldMs: 0,
        }),
      );
    // At the default percent two slots are many; at 20% they are not.
    expect(handsBack(SEAT_RULES.ownerSharePercent)).toBe(true);
    expect(ownerThreshold(SLOTS, 20)).toBe(2);
    expect(handsBack(20)).toBe(false);
  });

  describe("short work goes first at a turn's end too", () => {
    const held = (over: Partial<TurnEndFacts>, sessionLong: boolean) =>
      returnsSlotAtTurnEnd(
        asked({
          owners: [runs("agent:me", 1), runs("agent:new", 0)],
          waiting: [waits("agent:new", 1, true)],
          session: {
            sessionId: MINE,
            owner: ME,
            source: CHAT,
            long: sessionLong,
          },
          ...over,
        }),
      );

    test("a long session that held its slot the hold time hands it back to the long work waiting", () => {
      expect(held({}, true)).toBe(true);
    });

    test("a short session with its next turn queued keeps its slot from the long work in line, though that owner runs fewer", () => {
      expect(held({}, false)).toBe(false);
    });

    test("a long session hands its slot to a short session in line whose owner runs as many, and keeps it from long work of that owner", () => {
      const owners = [runs("agent:me", 1), runs("agent:same", 1)];
      expect(
        held({ owners, waiting: [waits("agent:same", 1, false)] }, true),
      ).toBe(true);
      expect(
        held({ owners, waiting: [waits("agent:same", 1, true)] }, true),
      ).toBe(false);
    });

    test("a short session hands its slot to another short session whose owner runs fewer, long work in line or not", () => {
      expect(
        held(
          { waiting: [waits("agent:new", 1, true), waits("agent:new", 1)] },
          false,
        ),
      ).toBe(true);
    });

    test("a long session running few keeps its slot under the hold time", () => {
      expect(held({ heldMs: HOLD_MS - 1 }, true)).toBe(false);
    });

    test("a long session keeps its slot when the long work's owner runs as many or more", () => {
      expect(
        held(
          {
            owners: [runs("agent:me", 1), runs("agent:more", 2)],
            waiting: [waits("agent:more", 1, true)],
          },
          true,
        ),
      ).toBe(false);
    });
  });

  test("a free slot goes to the long work first in line: a short session keeps its slot from the long work behind it, and a long session hands its own back", () => {
    const held = (sessionLong: boolean) =>
      returnsSlotAtTurnEnd(
        asked({
          free: 1,
          owners: [runs("agent:me", 1)],
          waiting: [
            waits("agent:first", 2, true),
            waits("agent:second", 1, true),
          ],
          session: {
            sessionId: MINE,
            owner: ME,
            source: CHAT,
            long: sessionLong,
          },
        }),
      );

    expect(held(false)).toBe(false);
    expect(held(true)).toBe(true);
  });

  test("a turn carried back is long work, whether or not its session ran long: one takes the free slot, and the next takes no short session's slot at its turn's end", () => {
    const back = (who: string, waitedS: number): WaitingSession => ({
      ...waits(who, waitedS, false),
      carriesYield: true,
    });
    expect(
      returnsSlotAtTurnEnd(
        asked({
          free: 1,
          owners: [runs("agent:me", 1)],
          waiting: [back("agent:first", 20), back("agent:second", 10)],
        }),
      ),
    ).toBe(false);
  });

  test("returnsSlotAtTurnEnd answers every cell of the table and hands back in five", () => {
    const PICKED = ["no one", "its owner's other session", "another owner"];
    const HELD = ["under the hold time", "the hold time"];
    const RUNNING = ["running few", "running many"];
    const SEATS = ["short", "enough"];
    const COVERED = ["covered", "uncovered"];
    const handedBack: string[] = [];
    let cells = 0;
    for (const picked of PICKED) {
      for (const held of HELD) {
        for (const running of RUNNING) {
          for (const seats of SEATS) {
            for (const covered of COVERED) {
              cells += 1;
              const waiting =
                picked === "no one"
                  ? []
                  : picked === "another owner"
                    ? [waits("agent:new", 1)]
                    : [waits("agent:me", HOLD_S)];
              const answer = returnsSlotAtTurnEnd(
                asked({
                  owners: [
                    runs("agent:me", running === "running many" ? 2 : 1),
                    runs("agent:new", 0),
                  ],
                  waiting,
                  heldMs: held === "the hold time" ? HOLD_MS : HOLD_MS - 1,
                  returning: seats === "enough" ? 1 : 0,
                  covered: covered === "covered",
                }),
              );
              if (answer) {
                handedBack.push(
                  [picked, held, running, seats, covered].join(", "),
                );
              }
            }
          }
        }
      }
    }
    expect(cells).toBe(48);
    expect(handedBack.sort()).toEqual(
      [
        "another owner, under the hold time, running many, short, covered",
        "another owner, the hold time, running many, short, covered",
        "another owner, the hold time, running few, short, covered",
        "its owner's other session, the hold time, running few, short, covered",
        "its owner's other session, the hold time, running many, short, covered",
      ].sort(),
    );
  });
});
