import { describe, expect, test } from "bun:test";
import { parseSessionId } from "@werft-ai/contracts";
import {
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "@werft-ai/contracts/queue-keys";
import {
  type OwnerFacts,
  ownerShare,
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
/** Ten slots at the default share: one slot is an owner's share. */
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
const waits = (who: string, waitedS: number): WaitingSession => ({
  sessionId: parseSessionId(crypto.randomUUID()),
  owner: owner(who),
  source: CHAT,
  since: at(NOW_S - waitedS),
  releasedAt: null,
});

/** Every slot taken, the slot held the hold time, a checkpoint covers it. */
const asked = (over: Partial<TurnEndFacts>): TurnEndFacts => ({
  slotLimit: SLOTS,
  ownerSharePercent: SEAT_RULES.ownerSharePercent,
  free: 0,
  returning: 0,
  owners: [],
  waiting: [],
  session: { sessionId: MINE, owner: ME, source: CHAT },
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

  test("a worker of an owner past its share hands its slot back at once when an owner under its share would be picked", () => {
    expect(ownerShare(SLOTS)).toBe(1);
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

  test("a session inside its share that held its slot less than the hold time keeps it", () => {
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

  test("returnsSlotAtTurnEnd answers every cell of the table and hands back in five", () => {
    const PICKED = ["no one", "its owner's other session", "another owner"];
    const HELD = ["under the hold time", "the hold time"];
    const SHARE = ["inside its share", "past its share"];
    const SEATS = ["short", "enough"];
    const COVERED = ["covered", "uncovered"];
    const handedBack: string[] = [];
    let cells = 0;
    for (const picked of PICKED) {
      for (const held of HELD) {
        for (const share of SHARE) {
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
                    runs("agent:me", share === "past its share" ? 2 : 1),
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
                  [picked, held, share, seats, covered].join(", "),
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
        "another owner, under the hold time, past its share, short, covered",
        "another owner, the hold time, past its share, short, covered",
        "another owner, the hold time, inside its share, short, covered",
        "its owner's other session, the hold time, inside its share, short, covered",
        "its owner's other session, the hold time, past its share, short, covered",
      ].sort(),
    );
  });
});
