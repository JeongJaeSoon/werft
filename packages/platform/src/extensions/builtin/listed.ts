import { z } from "zod";

/** How much of a list one answer gives; the rest is read on. */
export const LISTED_AT_ONCE = 20;

/** The argument a tool reads a list on with. */
export const nextField = z
  .string()
  .max(200)
  .optional()
  .describe("The last answer's `next`, to read on.");

/**
 * The part of a list after the item `next` names. A list that no longer has
 * that item is read from its start: something is seen twice, nothing missed.
 */
export function listedFrom<Item>(
  items: readonly Item[],
  idOf: (item: Item) => string,
  next: string | undefined,
): { shown: Item[]; next: string | null } {
  const from =
    next === undefined ? 0 : items.findIndex((item) => idOf(item) === next) + 1;
  const shown = items.slice(from, from + LISTED_AT_ONCE);
  const last = shown.at(-1);
  return {
    shown,
    next:
      last === undefined || from + shown.length >= items.length
        ? null
        : idOf(last),
  };
}
