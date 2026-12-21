/**
 * The shape of a card of the tiered price table and the helpers its rows are
 * written with. What a card means is in `model-prices-tiered.ts`.
 */

import { z } from "zod";

const usdPerMtok = z.number().finite().nonnegative();
const listedUsdPerMtok = z.number().finite().positive();
const https = z.url({ protocol: /^https$/ });

const ratesSchema = z.strictObject({
  input: listedUsdPerMtok,
  output: listedUsdPerMtok,
  cacheRead: usdPerMtok.optional(),
  cacheWrite: usdPerMtok.optional(),
  cacheWriteLong: usdPerMtok.optional(),
});

/** USD per million tokens; a part left out has no rate on the page. */
export type TieredRates = z.infer<typeof ratesSchema>;

const tierSchema = ratesSchema.extend({
  boundary: z.number().int().positive(),
  /** The tier starts at `boundary` itself, not one token past it. */
  inclusive: z.boolean(),
});

const PARTS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cacheWriteLong",
] as const;

const cardSchema = z
  .strictObject({
    source: z.array(https).min(1),
    boundarySource: https.optional(),
    checked: z.iso.date(),
    until: z.iso.date().optional(),
    /** A record of how the rates were read; nothing shows it. */
    note: z.string().min(1).optional(),
    base: ratesSchema,
    tiers: z.array(tierSchema).min(1),
  })
  .refine(
    ({ base, tiers }) =>
      tiers.every((tier, at) => {
        const before = at === 0 ? undefined : tiers[at - 1];
        const shorter = before ?? base;
        return (
          (before === undefined || tier.boundary > before.boundary) &&
          PARTS.every(
            (part) =>
              shorter[part] === undefined ||
              tier[part] === undefined ||
              tier[part] >= shorter[part],
          )
        );
      }),
    { message: "tiers out of order, or one cheaper than the one before it" },
  );

export const tieredCardsSchema = z.record(z.string().min(1), cardSchema);

export type TieredCard = z.infer<typeof cardSchema>;
type Tier = z.infer<typeof tierSchema>;

/** Input, output, then cache read, cache write and long-lived cache write. */
type Parts = [
  input: number,
  output: number,
  cacheRead?: number,
  cacheWrite?: number,
  cacheWriteLong?: number,
];

function ratesOf([
  input,
  output,
  cacheRead,
  cacheWrite,
  cacheWriteLong,
]: Parts): TieredRates {
  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(cacheWriteLong === undefined ? {} : { cacheWriteLong }),
  };
}

export const base = (...parts: Parts): TieredRates => ratesOf(parts);
export const gt = (boundary: number, ...parts: Parts): Tier => ({
  ...ratesOf(parts),
  boundary,
  inclusive: false,
});
export const ge = (boundary: number, ...parts: Parts): Tier => ({
  ...ratesOf(parts),
  boundary,
  inclusive: true,
});

const CHECKED = "2026-12-16";

type Shared = Pick<TieredCard, "source"> &
  Partial<Pick<TieredCard, "boundarySource" | "until" | "note">>;

/** Cards read from the same pages, each a base and its tiers, shortest first. */
export function cards(
  shared: Shared,
  byName: Readonly<Record<string, [TieredRates, ...Tier[]]>>,
): Record<string, TieredCard> {
  return Object.fromEntries(
    Object.entries(byName).map(([name, [rates, ...tiers]]) => [
      name,
      { ...shared, checked: CHECKED, base: rates, tiers },
    ]),
  );
}
