import { expect, test } from "bun:test";
import { LISTED_AT_ONCE, listedFrom } from "./listed.ts";

const items = (count: number) =>
  Array.from({ length: count }, (_, at) => `item-${at}`);
const same = (item: string) => item;

test("a list of one more than an answer holds is read in two", () => {
  const all = items(LISTED_AT_ONCE + 1);
  const first = listedFrom(all, same, undefined);
  expect(first).toEqual({
    shown: all.slice(0, LISTED_AT_ONCE),
    next: `item-${LISTED_AT_ONCE - 1}`,
  });
  expect(listedFrom(all, same, first.next ?? undefined)).toEqual({
    shown: all.slice(LISTED_AT_ONCE),
    next: null,
  });
});

test("a list that fits names nothing to read on", () => {
  for (const count of [0, 1, LISTED_AT_ONCE]) {
    expect(listedFrom(items(count), same, undefined).next).toBeNull();
  }
});

test("a place the list no longer has is read from its start", () => {
  expect(listedFrom(items(3), same, "gone").shown).toHaveLength(3);
});
