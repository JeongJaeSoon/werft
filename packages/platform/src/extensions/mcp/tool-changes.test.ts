import { describe, expect, test } from "bun:test";
import { seenMcpTools } from "./remote.ts";
import {
  mcpToolListChanges,
  mcpToolsOffAfter,
  unreadMcpTools,
} from "./tool-changes.ts";

type Marks = Record<string, boolean | null>;
const marks = (list: Marks) => new Map(Object.entries(list));

const offAfter = (over: {
  before: Marks | null;
  now: Marks;
  others?: Record<string, (boolean | null)[]>;
  toolDefault?: string;
  choices?: Record<string, string>;
  off?: Parameters<typeof mcpToolsOffAfter>[0]["off"];
}) =>
  mcpToolsOffAfter({
    before: over.before && marks(over.before),
    now: marks(over.now),
    others: new Map(
      Object.entries(over.others ?? {}).map(([name, of]) => [
        name,
        new Set(of),
      ]),
    ),
    toolDefault: over.toolDefault ?? "read_only",
    choices: over.choices ?? {},
    off: over.off ?? {},
  });

test("a list is told apart by name and mark, and one whose marks were not kept by name alone", () => {
  expect(
    mcpToolListChanges(
      marks({ stays: true, writes: true, reads: false, gone: true, old: null }),
      marks({ stays: true, writes: false, reads: true, new: false, old: true }),
    ),
  ).toEqual({
    added: ["new"],
    nowWrites: ["writes"],
    nowReads: ["reads"],
    removed: ["gone"],
  });
});

describe("what a read leaves off", () => {
  for (const toolDefault of ["allow_all", "read_only"]) {
    test(`${toolDefault}: a tool listed since is off, and none on the first read`, () => {
      const now = { was: true, reads: true, writes: false };
      expect(offAfter({ before: { was: true }, now, toolDefault })).toEqual({
        reads: "new",
        writes: "new",
      });
      expect(offAfter({ before: null, now, toolDefault })).toEqual({});
    });
  }

  test("an allow kept from when the server last listed it opens no new tool, and a block needs no mark", () => {
    const choices = { again: "allow", never: "block" };
    const now = { again: true, never: true };
    expect(offAfter({ before: {}, now, choices })).toEqual({ again: "new" });
  });

  test("one another account of the workspace is listed goes by the rules that stand", () => {
    const now = { shared: true, mine: true };
    const others = { shared: [true] };
    expect(offAfter({ before: {}, now, others })).toEqual({ mine: "new" });
  });

  test("where only reading tools go through, a mark that changed turns off either way", () => {
    const before = { edits: true, looks: false, allowed: true };
    const now = { edits: false, looks: true, allowed: false };
    const choices = { allowed: "allow" };
    expect(offAfter({ before, now, choices })).toEqual({
      edits: "now_writes",
      looks: "now_reads",
      allowed: "now_writes",
    });
    expect(
      offAfter({ before, now, choices, toolDefault: "allow_all" }),
    ).toEqual({});
  });

  test("a tool an owner allowed as one that writes stays on once it reads", () => {
    const choices = { looks: "allow" };
    expect(
      offAfter({ before: { looks: false }, now: { looks: true }, choices }),
    ).toEqual({});
  });

  test("a tool that is off stays off however the list is read next, until it is gone from all of them", () => {
    const off = { found: "new", edits: "now_writes", theirs: "new" } as const;
    const list = { found: true, edits: false };
    const others = { theirs: [true] };
    for (const before of [list, null]) {
      expect(offAfter({ before, now: list, others, off })).toEqual(off);
    }
    expect(offAfter({ before: list, now: {}, off })).toEqual({});
  });
});

describe("how many a session was given that were not read here", () => {
  const held = marks({ stays: true, writes: true, gone: true });

  test("each kind is counted, and nothing where the lists agree", () => {
    const seen = (parts: Record<string, [string, boolean][]>) => ({
      generation: 1,
      parts,
    });
    const now: [string, boolean][] = [
      ["stays", true],
      ["writes", false],
      ["new", true],
      ["newer", false],
    ];
    expect(unreadMcpTools(held, seen({ "": now }), [])).toEqual({
      added: 2,
      now_writes: 1,
      now_reads: 0,
      removed: 1,
    });
    const same = [...held].map(
      ([name, mark]) => [name, mark === true] as const,
    );
    expect(
      unreadMcpTools(held, { generation: 1, parts: { "": same } }, []),
    ).toBeNull();
    expect(unreadMcpTools(null, seen({ "": now }), [])).toBeNull();
    expect(unreadMcpTools(held, null, [])).toBeNull();
    // Another part of the server may still list what this one does not.
    expect(unreadMcpTools(held, seen({ "": now }), ["docs"])).toMatchObject({
      added: 2,
      removed: 0,
    });
  });

  test("a tool no session could call is not one of them", () => {
    expect(
      seenMcpTools("docs", [
        { name: "search", readOnly: true },
        { name: "search", readOnly: false },
        { name: "with space", readOnly: true },
      ]),
    ).toEqual([["search", true]]);
  });
});
