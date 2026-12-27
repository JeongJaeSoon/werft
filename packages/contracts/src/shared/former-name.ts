import type { z } from "zod";

/** An answer's field under the name the last release gave it. */
export const formerly = <T extends z.ZodType>(schema: T, now: string) =>
  schema.optional().meta({
    deprecated: true,
    description: `Same as \`${now}\`. Removed in the next release.`,
  });

/**
 * Gives each new name's value under its former name too, for one release: a
 * console tab opened before the rename and an API client still read those.
 */
export const withFormerNames =
  (formerNames: Readonly<Record<string, string>>) =>
  <T extends object>(value: T): T => {
    const both = { ...value } as Record<string, unknown>;
    for (const now in formerNames) {
      if (now in both) both[formerNames[now] as string] = both[now];
    }
    return both as T;
  };
