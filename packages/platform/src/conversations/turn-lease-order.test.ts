import { describe, expect, test } from "bun:test";
import type { ConversationTurnPriorityClass } from "@werft-ai/contracts";
import {
  type LeaseCandidate,
  leaseChoices,
  leaseOrder,
  leaseRequester,
  type SlotWork,
  slotFree,
  uncalledSlots,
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

  test("a requester is named by kind and id together", () => {
    expect(leaseRequester("user", "U1")).toBe("user:U1");
    expect(leaseRequester("agent", "U1")).toBe("agent:U1");
  });
});

describe("the installation's slots", () => {
  test("turns no person called and judgments share three quarters of the slots, rounded down", () => {
    const shares = [2, 3, 4, 5, 8, 16, 32, 64, 128, 1024].map((slots) => [
      slots,
      uncalledSlots(slots),
    ]);

    expect(shares).toEqual([
      [2, 1],
      [3, 2],
      [4, 3],
      [5, 3],
      [8, 6],
      [16, 12],
      [32, 24],
      [64, 48],
      [128, 96],
      [1024, 768],
    ]);
  });

  // Eight slots, six of them shared: what may take one, by what is taken.
  type Row = {
    name: string;
    work: SlotWork;
    total: number;
    uncalled: number;
    free: boolean;
  };
  const called = { kind: "turn", priorityClass: "called" } as const;
  const engaged = { kind: "turn", priorityClass: "engaged" } as const;
  const overheard = { kind: "turn", priorityClass: "overheard" } as const;
  const judgment = (calledWaiting: number) =>
    ({ kind: "judgment", calledWaiting }) as const;
  const ROWS: Row[] = [
    // Every slot taken: nothing.
    { name: "full, called", work: called, total: 8, uncalled: 2, free: false },
    {
      name: "full, engaged",
      work: engaged,
      total: 8,
      uncalled: 2,
      free: false,
    },
    {
      name: "full, judgment",
      work: judgment(0),
      total: 8,
      uncalled: 2,
      free: false,
    },
    // The shared six taken: a called turn still, nothing else.
    {
      name: "share taken, called",
      work: called,
      total: 7,
      uncalled: 6,
      free: true,
    },
    {
      name: "share taken, overheard",
      work: overheard,
      total: 6,
      uncalled: 6,
      free: false,
    },
    {
      name: "share taken, judgment",
      work: judgment(0),
      total: 6,
      uncalled: 6,
      free: false,
    },
    // Under both: any turn.
    { name: "free, engaged", work: engaged, total: 7, uncalled: 5, free: true },
    {
      name: "free, overheard",
      work: overheard,
      total: 5,
      uncalled: 5,
      free: true,
    },
    // A judgment leaves the free slots to the called turns waiting for them.
    {
      name: "judgment, room past the waiting",
      work: judgment(2),
      total: 5,
      uncalled: 3,
      free: true,
    },
    {
      name: "judgment, the waiting fill the rest",
      work: judgment(3),
      total: 5,
      uncalled: 3,
      free: false,
    },
    {
      name: "judgment, more waiting than free",
      work: judgment(6),
      total: 5,
      uncalled: 3,
      free: false,
    },
    {
      name: "engaged turn, called ones waiting",
      work: engaged,
      total: 5,
      uncalled: 3,
      free: true,
    },
  ];

  test("whether a turn or a judgment may take a slot: every row", () => {
    const answers = ROWS.map((row) => [
      row.name,
      slotFree(row.work, { total: row.total, uncalled: row.uncalled }, 8),
    ]);

    expect(answers).toEqual(ROWS.map((row) => [row.name, row.free]));
  });

  test("a turn with no class takes a slot as a called one does", () => {
    const inUse = { total: 6, uncalled: 6 };

    expect(slotFree({ kind: "turn", priorityClass: null }, inUse, 8)).toBe(
      true,
    );
    expect(slotFree(engaged, inUse, 8)).toBe(false);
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

    expect(
      ids(leaseChoices(turns, many, { total: 0, uncalled: 0 }, 8)),
    ).toEqual(["person", "agent"]);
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
    const inUse = { total: 0, uncalled: 0 };
    const taken: string[] = [];
    for (;;) {
      const next = leaseChoices(waiting, out, inUse, slots)[0];
      if (next === undefined) return taken;
      waiting.splice(waiting.indexOf(next), 1);
      taken.push(next.id);
      out.set(next.requester ?? "", (out.get(next.requester ?? "") ?? 0) + 1);
      inUse.total += 1;
      if (next.priorityClass !== "called") inUse.uncalled += 1;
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
