import { SessionServiceError } from "./access-control/service-errors.ts";

/** The values a request names, without those it leaves out. */
export const definedOnly = <Values extends object>(values: Values) =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as { [Key in keyof Values]: Exclude<Values[Key], undefined> };

/** What is stored with the values a change names; one left out stays. */
export const withChange = <Stored extends object>(
  stored: Stored,
  change: { readonly [Key in keyof Stored]?: Stored[Key] | undefined },
): Stored => ({ ...stored, ...definedOnly(change) });

/**
 * A change of a stored list: what to add and what to take out of it, or, from
 * a console older than those, all of it.
 */
export type ListChange =
  | { readonly add: readonly string[]; readonly remove: readonly string[] }
  | { readonly whole: readonly string[] };

export const listChangeOf = (
  whole: readonly string[] | undefined,
  add: readonly string[] = [],
  remove: readonly string[] = [],
): ListChange => (whole === undefined ? { add, remove } : { whole });

/**
 * The stored list once changed, in its order with what is added last. Null for
 * a whole one that is not the stored: it does not say what it was changed from.
 */
export function changedList(
  stored: readonly string[],
  change: ListChange,
): string[] | null {
  if ("whole" in change) {
    const whole = new Set(change.whole);
    const same =
      whole.size === new Set(stored).size &&
      stored.every((id) => whole.has(id));
    return same ? [...stored] : null;
  }
  const gone = new Set(change.remove);
  return [...new Set([...stored.filter((id) => !gone.has(id)), ...change.add])];
}

export const LIST_CHANGED = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "The list is not the one that was sent; read it again, and send what to add and what to remove",
    undefined,
    { reason_code: "list_changed" },
  );
