import { describe, expect, test } from "bun:test";
import type { ConversationTurnPriorityClass } from "@werft-ai/contracts";
import {
  type LeaseCandidate,
  leaseChoices,
  leaseOrder,
  leaseRequester,
  REQUESTER_TURNS_OUT,
  requesterFull,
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

  test("a Werft user with four turns out has no more handed out; other requesters are not counted so", () => {
    const four = new Map([
      [leaseRequester("user", "U1"), REQUESTER_TURNS_OUT],
      [leaseRequester("agent", "a1"), REQUESTER_TURNS_OUT],
      [leaseRequester("operator", "o1"), REQUESTER_TURNS_OUT],
      [leaseRequester("slack_user", "U1"), REQUESTER_TURNS_OUT],
      [leaseRequester("user", "U2"), REQUESTER_TURNS_OUT - 1],
    ]);

    expect(REQUESTER_TURNS_OUT).toBe(4);
    expect(
      [
        leaseRequester("user", "U1"),
        leaseRequester("agent", "a1"),
        leaseRequester("operator", "o1"),
        leaseRequester("slack_user", "U1"),
        leaseRequester("user", "U2"),
        null,
      ].map((requester) => requesterFull(requester, four)),
    ).toEqual([true, false, false, false, false, false]);
  });

  // One person with five called topics, an agent with three engaged ones:
  // taken one lease at a time until no turn may go.
  const leaseUntilNone = (slots: number) => {
    const u = leaseRequester("user", "U");
    const v = leaseRequester("agent", "V");
    const waiting: (LeaseCandidate & { id: string })[] = [
      ...[1, 2, 3, 4, 5].map((seq) => ({
        id: `U${seq}`,
        priorityClass: "called" as const,
        requester: u,
        seq,
      })),
      ...[6, 7, 8].map((seq) => ({
        id: `V${seq - 5}`,
        priorityClass: "engaged" as const,
        requester: v,
        seq,
      })),
    ];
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

  test("four slots: the person's called turns take every slot, the agent's wait", () => {
    expect(leaseUntilNone(4)).toEqual(["U1", "U2", "U3", "U4"]);
  });

  test("eight slots: the person stops at four out, the agent's three go, and a slot stays free for the next called turn", () => {
    expect(leaseUntilNone(8)).toEqual([
      "U1",
      "U2",
      "U3",
      "U4",
      "V1",
      "V2",
      "V3",
    ]);
  });
});
