import { describe, expect, test } from "bun:test";
import type { ConversationTurnPriorityClass } from "@werft-ai/contracts";
import {
  type LeaseCandidate,
  leaseChoices,
  leaseOrder,
  leaseRequester,
  type SlotWork,
  slotFree,
} from "./turn-lease-order.ts";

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

  test("called goes before engaged, and engaged before overheard, though the later class waited longer and its requester runs nothing", () => {
    const out = new Map([["user:busy", 4]]);
    expect(
      ids(
        leaseOrder(
          [
            candidate("overheard", "overheard", "agent:idle", 1),
            candidate("engaged", "engaged", "agent:idle", 2),
            candidate("called", "called", "user:busy", 3),
          ],
          out,
        ),
      ),
    ).toEqual(["called", "engaged", "overheard"]);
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

  test("a question asked in a work thread, the agent's turn queued as called, and a person's mention wait in the order queued, whichever came first", () => {
    const question = (seq: number) =>
      candidate("question", "called", leaseRequester("agent", "G"), seq);
    const mention = (seq: number) =>
      candidate("mention", "called", leaseRequester("user", "U"), seq);

    expect(ids(leaseOrder([mention(2), question(1)], new Map()))).toEqual([
      "question",
      "mention",
    ]);
    expect(ids(leaseOrder([question(2), mention(1)], new Map()))).toEqual([
      "mention",
      "question",
    ]);
  });

  test("a requester is named by kind and id together", () => {
    expect(leaseRequester("user", "U1")).toBe("user:U1");
    expect(leaseRequester("agent", "U1")).toBe("agent:U1");
  });
});

describe("the installation's slots", () => {
  // Eight slots: what may take one, by how many are taken.
  type Row = { name: string; work: SlotWork; total: number; free: boolean };
  const turn = { kind: "turn" } as const;
  const judgment = (calledWaiting: number) =>
    ({ kind: "judgment", calledWaiting }) as const;
  const ROWS: Row[] = [
    // Every slot taken: nothing.
    { name: "full, turn", work: turn, total: 8, free: false },
    { name: "full, judgment", work: judgment(0), total: 8, free: false },
    // None kept back: the last slot goes to a turn or a judgment alike.
    { name: "last slot, turn", work: turn, total: 7, free: true },
    { name: "last slot, judgment", work: judgment(0), total: 7, free: true },
    { name: "none taken, turn", work: turn, total: 0, free: true },
    // A judgment leaves the free slots to the called turns waiting for them.
    {
      name: "judgment, room past the waiting",
      work: judgment(2),
      total: 5,
      free: true,
    },
    {
      name: "judgment, the waiting fill the rest",
      work: judgment(3),
      total: 5,
      free: false,
    },
    {
      name: "judgment, more waiting than free",
      work: judgment(6),
      total: 5,
      free: false,
    },
  ];

  test("whether a turn or a judgment may take a slot: every row", () => {
    const answers = ROWS.map((row) => [
      row.name,
      slotFree(row.work, { total: row.total }, 8),
    ]);

    expect(answers).toEqual(ROWS.map((row) => [row.name, row.free]));
  });

  test("with no called turn waiting, turns no person called fill every free slot", () => {
    const agent = leaseRequester("agent", "V");
    const topics: [string, Class, string][] = [];
    for (let i = 1; i <= 10; i += 1) {
      topics.push([`V${i}`, i % 2 === 0 ? "engaged" : "overheard", agent]);
    }

    expect(leaseUntilNone(8, topics)).toHaveLength(8);
  });

  test("with every slot taken and turns of each class waiting, a called turn queued last takes the next free slot", () => {
    const waiting = [
      candidate("overheard", "overheard", leaseRequester("agent", "V"), 1),
      candidate("engaged", "engaged", leaseRequester("agent", "W"), 2),
      candidate("called", "called", leaseRequester("user", "U"), 3),
    ];

    expect(ids(leaseChoices(waiting, new Map(), { total: 8 }, 8))).toEqual([]);
    expect(ids(leaseChoices(waiting, new Map(), { total: 7 }, 8))[0]).toBe(
      "called",
    );
  });

  test("however many turns a requester has out, with a slot free their next turn goes", () => {
    const many = new Map([
      [leaseRequester("user", "U1"), 40],
      [leaseRequester("agent", "a1"), 40],
    ]);
    const turns = [
      candidate("person", "called", leaseRequester("user", "U1"), 1),
      candidate("agent", "engaged", leaseRequester("agent", "a1"), 2),
    ];

    expect(ids(leaseChoices(turns, many, { total: 0 }, 8))).toEqual([
      "person",
      "agent",
    ]);
  });

  // Each requester's topics, queued in the order given: taken one lease at a
  // time until no turn may go.
  const leaseUntilNone = (
    slots: number,
    topics: [id: string, Class, requester: string][],
  ) => {
    const waiting: (LeaseCandidate & { id: string })[] = topics.map(
      ([id, priorityClass, requester], index) => ({
        id,
        priorityClass,
        requester,
        seq: index + 1,
      }),
    );
    const out = new Map<string, number>();
    const inUse = { total: 0 };
    const taken: string[] = [];
    for (;;) {
      const next = leaseChoices(waiting, out, inUse, slots)[0];
      if (next === undefined) return taken;
      waiting.splice(waiting.indexOf(next), 1);
      taken.push(next.id);
      out.set(next.requester ?? "", (out.get(next.requester ?? "") ?? 0) + 1);
      inUse.total += 1;
    }
  };
  const u = leaseRequester("user", "U");
  const fiveTopicsAndAnAgent: [string, Class, string][] = [
    ["U1", "called", u],
    ["U2", "called", u],
    ["U3", "called", u],
    ["U4", "called", u],
    ["U5", "called", u],
    ["V1", "engaged", leaseRequester("agent", "V")],
    ["V2", "engaged", leaseRequester("agent", "V")],
    ["V3", "engaged", leaseRequester("agent", "V")],
  ];

  test("one person mentions in five threads at once: with slots free all five go, the fifth too", () => {
    expect(leaseUntilNone(8, fiveTopicsAndAnAgent)).toEqual([
      "U1",
      "U2",
      "U3",
      "U4",
      "U5",
      "V1",
      "V2",
      "V3",
    ]);
  });

  test("four slots: the person's called turns take every slot, the fifth and the agent's wait", () => {
    expect(leaseUntilNone(4, fiveTopicsAndAnAgent)).toEqual([
      "U1",
      "U2",
      "U3",
      "U4",
    ]);
  });

  test("with too few slots, a person who has run fewer goes before the next of one with more, though queued later", () => {
    const a = leaseRequester("user", "A");
    const b = leaseRequester("user", "B");

    expect(
      leaseUntilNone(4, [
        ["A1", "called", a],
        ["A2", "called", a],
        ["A3", "called", a],
        ["A4", "called", a],
        ["A5", "called", a],
        ["B1", "called", b],
      ]),
    ).toEqual(["A1", "B1", "A2", "A3"]);
  });
});
