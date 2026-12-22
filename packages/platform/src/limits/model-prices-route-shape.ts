/**
 * The shape of a row of the route price table and the helper its rows are
 * written with. What a row means is in `model-prices-route.ts`.
 */

import { z } from "zod";

const listedUsdPerMtok = z.number().finite().positive();

export const rowSchema = z.strictObject({
  source: z.array(z.url({ protocol: /^https$/ })).min(1),
  checked: z.iso.date(),
  /** A record of how the rates were read; nothing shows it. */
  note: z.string().min(1),
  input: listedUsdPerMtok,
  output: listedUsdPerMtok,
  cacheRead: listedUsdPerMtok.optional(),
  cacheWrite: listedUsdPerMtok.optional(),
  cacheWriteLong: listedUsdPerMtok.optional(),
});

export type RouteRow = z.infer<typeof rowSchema>;

/** Input, output, then cache read, five-minute and one-hour cache writes. */
export type Parts = [
  input: number,
  output: number,
  cacheRead?: number,
  cacheWrite?: number,
  cacheWriteLong?: number,
];

export type Shared = {
  /** One page for every row, or the page a row's own name leads to. */
  source: string | ((name: string) => string);
  note: string;
  /** The day the pages were read. */
  checked: string;
};

/** Rows read from the same pages, each its rates in `Parts` order. */
export function rows(
  shared: Shared,
  byName: Readonly<Record<string, Parts>>,
): Record<string, RouteRow> {
  return Object.fromEntries(
    Object.entries(byName).map(
      ([name, [input, output, cacheRead, cacheWrite, cacheWriteLong]]) => [
        name,
        {
          source: [
            typeof shared.source === "string"
              ? shared.source
              : shared.source(name),
          ],
          checked: shared.checked,
          note: shared.note,
          input,
          output,
          cacheRead,
          cacheWrite,
          cacheWriteLong,
        },
      ],
    ),
  );
}
