/**
 * What a call to an OpenAI model, such as a GPT model a LiteLLM connection
 * serves, is charged per million tokens, by the model the answer names. List prices, text tokens only, from
 * https://developers.openai.com/api/docs/pricing; each card carries the day
 * it was last checked against that page. The page gives no date of its own.
 *
 * Not priced: the cyber, Rosalind, Law, Healthcare and search models (a model
 * missing here is priced from `model-prices-tiered.ts` or
 * `model-prices-route.ts`, or has no amount when neither names it) and the data-residency
 * uplift (the connection's default endpoint is not a regional one).
 *
 * Cached input is priced by the call's `cache_read_input_tokens`. A prompt
 * past 272K input tokens, cached ones included, pays the second rate card on
 * every part of the call.
 *
 * The cards are checked against `cardsSchema` when the module loads, so a
 * typo that would undercharge (a negative rate, a long card cheaper than the
 * short one, a tier below 1x) fails the process instead of the bill.
 */

import { z } from "zod";

const usdPerMtok = z.number().finite().nonnegative();

const ratesSchema = z.strictObject({
  inputUsdPerMtok: usdPerMtok,
  outputUsdPerMtok: usdPerMtok,
  cacheReadUsdPerMtok: usdPerMtok,
});

export type OpenAiRates = z.infer<typeof ratesSchema>;

const cardSchema = z
  .strictObject({
    /** The page the rates were read from. */
    source: z.url({ protocol: /^https$/ }),
    /** The day the card was checked against that page. */
    checked: z.iso.date(),
    short: ratesSchema,
    long: ratesSchema.optional(),
    /**
     * A speed tier's tab on the page, as a multiple of the model's standard
     * rates. Every model a tab lists pays one multiple on every part, long
     * context and cache writes included.
     */
    speeds: z.record(
      z.string().refine((name) => name !== "standard"),
      z.number().finite().min(1),
    ),
  })
  .refine(
    ({ short, long }) =>
      long === undefined ||
      (long.inputUsdPerMtok >= short.inputUsdPerMtok &&
        long.outputUsdPerMtok >= short.outputUsdPerMtok &&
        long.cacheReadUsdPerMtok >= short.cacheReadUsdPerMtok),
    { message: "a long-context rate is below its short one" },
  );

export const openAiCardsSchema = z.record(z.string().min(1), cardSchema);
const cardsSchema = openAiCardsSchema;

type Card = z.infer<typeof cardSchema>;
type Speeds = Card["speeds"];

/** Input at which the long-context rates start: ">272K input tokens". */
export const OPENAI_LONG_CONTEXT_TOKENS = 272_000;

function rates(input: number, cached: number, output: number): OpenAiRates {
  return {
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: cached,
  };
}

const SOURCE = "https://developers.openai.com/api/docs/pricing";
const CHECKED = "2026-11-12";
const CHECKED_NEW = "2026-12-15";

// The Fast tab doubles every model it lists but `gpt-5.5`. The tab shows no
// long-context rates for `gpt-5.5` and `gpt-5.4`; their long card is charged
// the same multiple.
const FAST: Speeds = { fast: 2 };
const ULTRAFAST: Speeds = { fast: 2, ultrafast: 6 };
// The Nano models, the Pro ones and `chat-latest` are on neither tab.
const STANDARD_ONLY: Speeds = {};

function card(
  short: OpenAiRates,
  long: OpenAiRates | undefined,
  speeds: Speeds,
  checked: string = CHECKED,
): Card {
  const entry = { source: SOURCE, checked, short, speeds };
  return long === undefined ? entry : { ...entry, long };
}

/** Ids as the page writes them; a dated snapshot is looked up by its base. */
const CARDS: Readonly<Record<string, Card>> = cardsSchema.parse({
  "gpt-6.3-astra": card(
    rates(8, 0.4, 40),
    rates(16, 0.8, 60),
    FAST,
    CHECKED_NEW,
  ),
  // The page's Ultrafast price for these two is a 3x promotion until
  // 2027-02-28 and 6x from 2027-03-01. 6x is kept: the dearer one is the safe
  // one for a budget.
  "gpt-6.2-astra": card(
    rates(8, 0.4, 40),
    rates(16, 0.8, 60),
    ULTRAFAST,
    CHECKED_NEW,
  ),
  "gpt-6.2-sol": card(
    rates(2, 0.1, 10),
    rates(4, 0.2, 15),
    ULTRAFAST,
    CHECKED_NEW,
  ),
  "gpt-6.1-sol": card(rates(2, 0.1, 10), rates(4, 0.2, 15), ULTRAFAST),
  "gpt-6.1-terra": card(rates(1, 0.05, 5), rates(2, 0.1, 7.5), FAST),
  "gpt-6-luna": card(rates(0.1, 0.01, 0.5), rates(0.2, 0.02, 0.75), FAST),
  "gpt-6-sol": card(rates(2, 0.2, 10), rates(4, 0.4, 15), FAST),
  "gpt-6-astra": card(rates(10, 1, 50), rates(20, 2, 75), ULTRAFAST),
  "gpt-5.6-sol": card(rates(5, 0.5, 30), rates(10, 1, 45), FAST, "2026-12-05"),
  "gpt-5.6-terra": card(rates(2, 0.2, 12), rates(4, 0.4, 18), FAST),
  "gpt-5.6-luna": card(rates(0.2, 0.02, 1.2), rates(0.4, 0.04, 1.8), FAST),
  "gpt-5.5": card(rates(5, 0.5, 30), rates(10, 1, 45), { fast: 2.5 }),
  "gpt-5.4": card(rates(2.5, 0.25, 15), rates(5, 0.5, 22.5), FAST),
  "gpt-5.4-mini": card(rates(0.75, 0.075, 4.5), undefined, FAST),
  "gpt-5.4-nano": card(rates(0.2, 0.02, 1.25), undefined, STANDARD_ONLY),
  "gpt-5.3-codex": card(rates(1.75, 0.175, 14), undefined, FAST),
  "gpt-5.2": card(rates(1.75, 0.175, 14), undefined, FAST),
  "gpt-5.1": card(rates(1.25, 0.125, 10), undefined, FAST),
  "chat-latest": card(rates(5, 0.5, 30), undefined, STANDARD_ONLY, CHECKED_NEW),
});

/**
 * The Pro models give no cached-input rate, so a cache read pays the input
 * rate.
 */
const PRO_CARDS: Readonly<Record<string, Card>> = cardsSchema.parse({
  "gpt-5.5-pro": card(rates(30, 30, 180), rates(60, 60, 270), STANDARD_ONLY),
  "gpt-5.4-pro": card(rates(30, 30, 180), rates(60, 60, 270), STANDARD_ONLY),
  "gpt-5.2-pro": card(rates(21, 21, 168), undefined, STANDARD_ONLY),
});

/** Every card, for checks that walk the table. */
export const OPENAI_CARDS: Readonly<Record<string, Card>> = {
  ...CARDS,
  ...PRO_CARDS,
};

/**
 * GPT-5.6 and later bill a cache write above the input rate: 1.25x for the
 * default 30 minutes, 2.5x for the 12-hour lifetime. A model whose card
 * shows no write rate is charged the same, which only errs high.
 */
export const OPENAI_CACHE_WRITE_30M = 1.25;
export const OPENAI_CACHE_WRITE_12H = 2.5;

/**
 * The highest multiple any card has for any tier: what a tier the model's
 * card does not list is charged, whatever its name. A tier the page adds
 * later must not be priced below the dearest one the table knows.
 */
export const TOP_SPEED_MULTIPLIER = Math.max(
  ...Object.values(OPENAI_CARDS).flatMap((entry) =>
    Object.values(entry.speeds),
  ),
);

const DATED_SNAPSHOT = /-\d{4}-\d{2}-\d{2}$/;

function cardFor(model: string): Card | undefined {
  const base = model.replace(DATED_SNAPSHOT, "");
  return Object.hasOwn(OPENAI_CARDS, base) ? OPENAI_CARDS[base] : undefined;
}

/**
 * The rates for a call, or undefined for a model not in the table. An answer
 * names the dated snapshot it ran (`gpt-5.5-2026-04-23`), which prices as
 * its base.
 */
export function openAiRatesFor(
  model: string,
  promptTokens: number,
): OpenAiRates | undefined {
  const entry = cardFor(model);
  if (entry === undefined) return undefined;
  // A model whose long rates the page does not give has none (undefined)
  // past the threshold: it is not priced at its short rates.
  return promptTokens > OPENAI_LONG_CONTEXT_TOKENS ? entry.long : entry.short;
}

/** Whether the table names the model, whatever the prompt's length. */
export function openAiNames(model: string): boolean {
  return cardFor(model) !== undefined;
}

/** What a model the table names multiplies its rates by at `speed`. */
export function openAiSpeedMultiplier(model: string, speed: string): number {
  if (speed === "standard") return 1;
  const speeds = cardFor(model)?.speeds ?? {};
  return Object.hasOwn(speeds, speed)
    ? (speeds[speed] ?? TOP_SPEED_MULTIPLIER)
    : TOP_SPEED_MULTIPLIER;
}

/**
 * What a model no card names, which may still be an OpenAI one, multiplies
 * its rates by at `speed`: the highest multiple any card has for that tier,
 * or the highest of any tier for one no card lists.
 */
export function openAiTierMultiplier(speed: string): number {
  if (speed === "standard") return 1;
  const listed = Object.values(OPENAI_CARDS).flatMap((entry) =>
    Object.hasOwn(entry.speeds, speed) ? [entry.speeds[speed] ?? 0] : [],
  );
  return listed.length === 0 ? TOP_SPEED_MULTIPLIER : Math.max(...listed);
}
