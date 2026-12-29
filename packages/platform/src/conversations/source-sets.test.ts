import { describe, expect, test } from "bun:test";
import type { ConversationInputId } from "@werft-ai/contracts";
import {
  EMPTY_SOURCE_SET,
  mergeSources,
  placeSource,
  readSources,
  SOURCE_SET_LIMIT,
  type SourceKey,
  sourceSetOf,
  storedSourceSet,
  turnSources,
  unionSourceSets,
  withDirectSources,
} from "./source-sets.ts";

const place = (ts: string) => ({ teamId: "T1", channelId: "C1", ts });
const input = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` as ConversationInputId;
const a = placeSource(place("1.1"));
const b = placeSource(place("2.2"));

describe("mergeSources", () => {
  test("is the union in first-seen order, each input once", () => {
    expect(mergeSources([[a, b], [b, a], [a]])).toEqual({
      keys: [a, b],
      overflow: false,
    });
  });

  test("one input by place or by row; a known part fills the gap", () => {
    const withRow: SourceKey = { inputId: input(1), place: null };
    const both: SourceKey = { inputId: input(1), place: place("1.1") };
    expect(mergeSources([[a], [both]]).keys).toEqual([both]);
    expect(mergeSources([[withRow], [a], [both]]).keys).toEqual([both]);
    // Different rows at different places stay two.
    expect(mergeSources([[withRow], [b]]).keys).toHaveLength(2);
  });

  test("past the limit keeps the first keys and says overflow", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      placeSource(place(`${i + 1}.0`)),
    );
    const merged = mergeSources([many], 3);
    expect(merged.keys).toEqual(many.slice(0, 3));
    expect(merged.overflow).toBe(true);
    // At the limit exactly is no overflow; a repeat past it is none either.
    expect(mergeSources([many.slice(0, 3), [many[0] as SourceKey]], 3)).toEqual(
      { keys: many.slice(0, 3), overflow: false },
    );
    expect(SOURCE_SET_LIMIT).toBe(256);
  });
});

describe("what a tool only read", () => {
  test("is told from what was asked, once stored and read back", () => {
    const [read] = readSources([a]);
    if (read === undefined) throw new Error("no key");
    const set = { direct: [read, b], inherited: [], overflow: false };
    const stored = storedSourceSet(set);
    expect(sourceSetOf(stored)).toEqual(set);
    // As a release that does not tell the two apart takes it: all it rests on.
    expect(stored?.direct).toHaveLength(2);
    expect(stored?.inherited).toEqual(stored?.direct.slice(0, 1));
  });

  test("is asked for once anything asked for it too", () => {
    const read = readSources([a]);
    expect(mergeSources([read, [a]]).keys).toEqual([a]);
    expect(mergeSources([[a], read]).keys).toEqual([a]);
    expect(mergeSources([read, read]).keys).toEqual(read);
  });
});

describe("unionSourceSets", () => {
  const keys = (count: number, from = 0) =>
    Array.from({ length: count }, (_, i) =>
      placeSource(place(`${from + i + 1}.0`)),
    );

  test("direct joins direct and inherited joins inherited, the first set's keys first", () => {
    expect(
      unionSourceSets(
        { direct: [a], inherited: [b], overflow: false },
        { direct: [b, a], inherited: [a], overflow: false },
      ),
    ).toEqual({ direct: [a, b], inherited: [b, a], overflow: false });
  });

  test("256 keys a side are kept and the 257th is none", () => {
    const set = (direct: SourceKey[], inherited: SourceKey[] = []) => ({
      direct,
      inherited,
      overflow: false,
    });
    expect(unionSourceSets(set(keys(255)), set(keys(1, 255)))).toEqual(
      set(keys(256)),
    );
    expect(unionSourceSets(set(keys(256)), set(keys(1, 256)))).toBe(null);
    expect(unionSourceSets(set([], keys(256)), set([], keys(1, 256)))).toBe(
      null,
    );
    // A key both sets hold is counted once.
    expect(unionSourceSets(set(keys(256)), set(keys(1)))).toEqual(
      set(keys(256)),
    );
  });

  test("a set that says overflow makes none", () => {
    const over = { direct: [a], inherited: [], overflow: true };
    expect(unionSourceSets(over, EMPTY_SOURCE_SET)).toBe(null);
    expect(unionSourceSets(EMPTY_SOURCE_SET, over)).toBe(null);
  });
});

describe("turnSources", () => {
  test("a later turn inherits every earlier turn's keys, not as direct", () => {
    const first = turnSources({ direct: [a], earlier: [] });
    expect(first).toEqual({ direct: [a], inherited: [], overflow: false });
    const second = turnSources({ direct: [], earlier: [first] });
    expect(second).toEqual({ direct: [], inherited: [a], overflow: false });
    const third = turnSources({ direct: [b], earlier: [first, second] });
    expect(third).toEqual({ direct: [b], inherited: [a], overflow: false });
  });

  test("a session with no sources gives its turns none", () => {
    expect(turnSources({ direct: [], earlier: [EMPTY_SOURCE_SET] })).toEqual(
      EMPTY_SOURCE_SET,
    );
  });

  test("past the limit the direct keys stay and the oldest inherited ones fill the rest", () => {
    const old = Array.from({ length: 4 }, (_, i) =>
      placeSource(place(`${i + 1}.0`)),
    );
    const set = turnSources({
      direct: [b],
      earlier: [{ direct: old, inherited: [], overflow: false }],
      limit: 3,
    });
    expect(set).toEqual({
      direct: [b],
      inherited: old.slice(0, 2),
      overflow: true,
    });
  });

  test("an overflowed earlier set overflows every later one", () => {
    const set = turnSources({
      direct: [],
      earlier: [{ direct: [a], inherited: [], overflow: true }],
    });
    expect(set.overflow).toBe(true);
  });
});

describe("withDirectSources", () => {
  test("adds what a tool read to the direct sources, moving it out of the inherited ones", () => {
    const c = placeSource(place("3.3"));
    const set = { direct: [a], inherited: [b, c], overflow: false };
    expect(withDirectSources(set, [b, a])).toEqual({
      direct: [a, b],
      inherited: [c],
      overflow: false,
    });
  });

  test("past the limit says overflow, which an earlier overflow keeps", () => {
    const set = { direct: [a], inherited: [], overflow: false };
    expect(withDirectSources(set, [b], 1).overflow).toBe(true);
    expect(withDirectSources({ ...set, overflow: true }, [], 10).overflow).toBe(
      true,
    );
  });
});

describe("stored shape", () => {
  test("round-trips, holds places and ids only, and stores no empty set", () => {
    const set = {
      direct: [{ inputId: input(7), place: place("1.1") }],
      inherited: [b],
      overflow: false,
    };
    const stored = storedSourceSet(set);
    expect(stored).toEqual({
      direct: [
        { input_id: input(7), team_id: "T1", channel_id: "C1", ts: "1.1" },
      ],
      inherited: [{ team_id: "T1", channel_id: "C1", ts: "2.2" }],
    });
    expect(sourceSetOf(stored)).toEqual(set);
    expect(storedSourceSet(EMPTY_SOURCE_SET)).toBeNull();
    expect(
      storedSourceSet({ direct: [], inherited: [a], overflow: true }),
    ).toEqual({
      direct: [],
      inherited: [{ team_id: "T1", channel_id: "C1", ts: "1.1" }],
      overflow: true,
    });
    // One that names nothing but came from something is no empty set.
    const unlisted = { direct: [], inherited: [], overflow: true };
    expect(storedSourceSet(unlisted)).toEqual({ ...unlisted, overflow: true });
    expect(sourceSetOf(unlisted)).toEqual(unlisted);
  });

  test("the stored bytes keep their snake_case keys, whatever a key's fields are named", () => {
    const STORED =
      '{"direct":[{"input_id":"00000000-0000-4000-8000-000000000007","team_id":"T1","channel_id":"C1","ts":"1.1"},{"team_id":"T1","channel_id":"C1","ts":"2.2"}],"inherited":[{"input_id":"00000000-0000-4000-8000-000000000008"}],"overflow":true}';
    expect(
      JSON.stringify(storedSourceSet(sourceSetOf(JSON.parse(STORED)))),
    ).toBe(STORED);
    expect(
      JSON.stringify(
        storedSourceSet({ direct: [a], inherited: [], overflow: false }),
      ),
    ).toBe(
      '{"direct":[{"team_id":"T1","channel_id":"C1","ts":"1.1"}],"inherited":[]}',
    );
  });

  test("null and shapes it cannot read are the empty set", () => {
    expect(sourceSetOf(null)).toEqual(EMPTY_SOURCE_SET);
    expect(sourceSetOf({ direct: [{ text: "hi" }], inherited: [] })).toEqual(
      EMPTY_SOURCE_SET,
    );
    expect(
      sourceSetOf({ direct: [{ team_id: "T1", ts: "1.1" }], inherited: [] }),
    ).toEqual(EMPTY_SOURCE_SET);
  });
});
