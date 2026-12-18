import { describe, expect, test } from "bun:test";
import type { ConversationTurnPriorityClass } from "@werft-ai/contracts";
import { leaseOrder, leaseRequester } from "./turn-lease-order.ts";

type Class = ConversationTurnPriorityClass;

// One cell: candidate `a` against candidate `b`, each with its class, its
// requester's turns out now and its place in the order queued.
type Cell = {
  a: [Class, out: number, seq: number];
  b: [Class, out: number, seq: number];
  first: "a" | "b";
};

// Class (a before, same, a behind) x turns out (a fewer, same, a more) x
// queued (a first, a later): every cell, the one that goes first written out.
const CELLS: Cell[] = [
  // a's class is before b's: a, whatever else.
  { a: ["called", 0, 1], b: ["engaged", 2, 2], first: "a" },
  { a: ["called", 0, 2], b: ["engaged", 2, 1], first: "a" },
  { a: ["called", 1, 1], b: ["engaged", 1, 2], first: "a" },
  { a: ["called", 1, 2], b: ["engaged", 1, 1], first: "a" },
  { a: ["called", 3, 1], b: ["engaged", 1, 2], first: "a" },
  { a: ["called", 3, 2], b: ["engaged", 1, 1], first: "a" },
  // The same class: the requester with fewer turns out, then the one queued first.
  { a: ["called", 0, 1], b: ["called", 2, 2], first: "a" },
  { a: ["called", 0, 2], b: ["called", 2, 1], first: "a" },
  { a: ["called", 1, 1], b: ["called", 1, 2], first: "a" },
  { a: ["called", 1, 2], b: ["called", 1, 1], first: "b" },
  { a: ["called", 3, 1], b: ["called", 1, 2], first: "b" },
  { a: ["called", 3, 2], b: ["called", 1, 1], first: "b" },
  // a's class is behind b's: b, whatever else.
  { a: ["overheard", 0, 1], b: ["engaged", 2, 2], first: "b" },
  { a: ["overheard", 0, 2], b: ["engaged", 2, 1], first: "b" },
  { a: ["overheard", 1, 1], b: ["engaged", 1, 2], first: "b" },
  { a: ["overheard", 1, 2], b: ["engaged", 1, 1], first: "b" },
  { a: ["overheard", 3, 1], b: ["engaged", 1, 2], first: "b" },
  { a: ["overheard", 3, 2], b: ["engaged", 1, 1], first: "b" },
];

const candidate = (
  id: string,
  priorityClass: Class | null,
  requester: string | null,
  seq: number,
) => ({ id, priorityClass, requester, seq });

const ids = (ordered: Array<{ id: string }>) => ordered.map(({ id }) => id);

describe("the order a lease tries waiting turns in", () => {
  test("class, then the requester with the fewest turns out, then the turn queued first: all 18 cells", () => {
    expect(CELLS).toHaveLength(18);
    for (const cell of CELLS) {
      const a = candidate("a", cell.a[0], "user:A", cell.a[2]);
      const b = candidate("b", cell.b[0], "user:B", cell.b[2]);
      const out = new Map([
        ["user:A", cell.a[1]],
        ["user:B", cell.b[1]],
      ]);
      // Whichever way round they are given.
      expect([cell, ids(leaseOrder([a, b], out))[0]]).toEqual([
        cell,
        cell.first,
      ]);
      expect([cell, ids(leaseOrder([b, a], out))[0]]).toEqual([
        cell,
        cell.first,
      ]);
    }
  });

  test("called goes before engaged, engaged before overheard, and overheard before scheduled, though the later class waited longer and its requester runs nothing", () => {
    const out = new Map([["user:busy", 4]]);
    expect(
      ids(
        leaseOrder(
          [
            candidate("scheduled", "scheduled", "routine:idle", 0),
            candidate("overheard", "overheard", "agent:idle", 1),
            candidate("engaged", "engaged", "agent:idle", 2),
            candidate("called", "called", "user:busy", 3),
          ],
          out,
        ),
      ),
    ).toEqual(["called", "engaged", "overheard", "scheduled"]);
  });

  test("a turn with no class is read as called, and one with no requester as running nothing", () => {
    const out = new Map([["user:A", 1]]);
    // No class: beside a called turn, not behind it, and before an engaged one.
    expect(
      ids(
        leaseOrder(
          [
            candidate("engaged", "engaged", "agent:G", 1),
            candidate("called", "called", "user:B", 3),
            candidate("old", null, null, 2),
          ],
          out,
        ),
      ),
    ).toEqual(["old", "called", "engaged"]);
    // No requester counts none out: before a requester with one out, though queued later.
    expect(
      ids(
        leaseOrder(
          [
            candidate("called", "called", "user:A", 1),
            candidate("old", null, null, 2),
          ],
          out,
        ),
      ),
    ).toEqual(["old", "called"]);
    // A requester the count does not name has none out either.
    expect(
      ids(
        leaseOrder(
          [
            candidate("counted", "called", "user:A", 1),
            candidate("unnamed", "called", "user:Z", 2),
          ],
          out,
        ),
      ),
    ).toEqual(["unnamed", "counted"]);
  });

  test("seven waiting turns of three classes and five requesters come out in one order", () => {
    const out = new Map([
      [leaseRequester("user", "U1"), 2],
      [leaseRequester("user", "U2"), 1],
      [leaseRequester("agent", "G1"), 1],
    ]);
    const waiting = [
      candidate("overheard-g1", "overheard", "agent:G1", 1),
      candidate("called-u1-first", "called", "user:U1", 2),
      candidate("engaged-g2", "engaged", "agent:G2", 3),
      candidate("called-u2", "called", "user:U2", 4),
      candidate("called-u1-second", "called", "user:U1", 5),
      candidate("engaged-g1", "engaged", "agent:G1", 6),
      candidate("called-u3", "called", "user:U3", 7),
    ];
    const given = ids(waiting);

    expect(ids(leaseOrder(waiting, out))).toEqual([
      "called-u3",
      "called-u2",
      "called-u1-first",
      "called-u1-second",
      "engaged-g2",
      "engaged-g1",
      "overheard-g1",
    ]);
    // What it was given is left as it was.
    expect(ids(waiting)).toEqual(given);
  });

  test("a By The Way question, the agent's turn queued as called, and a person's mention wait in the order queued, whichever came first", () => {
    const btw = (seq: number) =>
      candidate("btw", "called", leaseRequester("agent", "G"), seq);
    const mention = (seq: number) =>
      candidate("mention", "called", leaseRequester("user", "U"), seq);

    expect(ids(leaseOrder([mention(2), btw(1)], new Map()))).toEqual([
      "btw",
      "mention",
    ]);
    expect(ids(leaseOrder([btw(2), mention(1)], new Map()))).toEqual([
      "mention",
      "btw",
    ]);
  });

  test("a requester is named by kind and id together", () => {
    expect(leaseRequester("user", "U1")).toBe("user:U1");
    expect(leaseRequester("agent", "U1")).toBe("agent:U1");
  });
});
