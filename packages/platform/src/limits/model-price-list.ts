/**
 * The price tables as one list, for the console to show: every name a table
 * prices, at the rates a call of that name is charged, in the order a call
 * picks a table (`priceProviderUsage`). Parts no table gives are null.
 */

import type { ModelPrice } from "@werft-ai/contracts";
import {
  BEFORE_4_6_CONTEXT_TOKENS,
  claudeSpeedMultiplier,
  filledRates,
  type ModelRateBook,
  namedByTables,
  SNAPSHOT_WRITES,
} from "./model-prices.ts";
import {
  CLAUDE_CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M,
  CLAUDE_CARDS,
  CLAUDE_GEO_PERCENT,
  type ClaudeRates,
} from "./model-prices-claude.ts";
import {
  type LiteLlmRates,
  liteLlmRatesFor,
  liteLlmRows,
} from "./model-prices-litellm.ts";
import {
  OPENAI_CACHE_WRITE_12H,
  OPENAI_CACHE_WRITE_30M,
  OPENAI_CARDS,
  OPENAI_LONG_CONTEXT_TOKENS,
  type OpenAiRates,
  openAiSpeedMultiplier,
  openAiTierMultiplier,
} from "./model-prices-openai.ts";
import {
  TIERED_CARDS,
  type TieredRates,
  tieredNames,
} from "./model-prices-tiered.ts";

type Rates = Pick<
  ModelPrice,
  "input" | "output" | "cache_read" | "cache_write" | "cache_write_long"
>;

const US_MULTIPLIER = (CLAUDE_GEO_PERCENT.us ?? 100) / 100;

const claudeRates = (card: ClaudeRates): Rates => ({
  input: card.inputUsdPerMtok,
  output: card.outputUsdPerMtok,
  cache_read: card.cacheReadUsdPerMtok,
  cache_write: card.inputUsdPerMtok * CLAUDE_CACHE_WRITE_5M,
  cache_write_long: card.inputUsdPerMtok * CLAUDE_CACHE_WRITE_1H,
});

const openAiRates = (card: OpenAiRates): Rates => ({
  input: card.inputUsdPerMtok,
  output: card.outputUsdPerMtok,
  cache_read: card.cacheReadUsdPerMtok,
  cache_write: card.inputUsdPerMtok * OPENAI_CACHE_WRITE_30M,
  cache_write_long: card.inputUsdPerMtok * OPENAI_CACHE_WRITE_12H,
});

/**
 * Each part `given` has, as a call is charged it (`filled` raises a write
 * below what it may cost); null for a part it does not have.
 */
const listed = (
  given: Partial<TieredRates>,
  filled: ReturnType<typeof filledRates>,
): Rates => ({
  input: filled.input,
  output: filled.output,
  cache_read: given.cacheRead === undefined ? null : filled.cacheRead,
  cache_write: given.cacheWrite === undefined ? null : filled.cacheWrite,
  cache_write_long:
    given.cacheWriteLong === undefined ? null : filled.cacheWriteLong,
});

const tieredRates = (rates: TieredRates) => listed(rates, filledRates(rates));

const snapshotRates = (
  model: string,
  given: { cacheRead: number; cacheWrite: number; cacheWriteLong: number },
  promptTokens: number,
): Rates => {
  // The snapshot writes a part it has no rate for as 0.
  const has = (part: number) => part || undefined;
  return listed(
    {
      cacheRead: has(given.cacheRead),
      cacheWrite: has(given.cacheWrite),
      cacheWriteLong: has(given.cacheWriteLong),
    },
    // Never undefined: the name is one of the snapshot's own rows.
    liteLlmRatesFor(model, promptTokens, SNAPSHOT_WRITES) as LiteLlmRates,
  );
};

export type ConnectionRates = {
  readonly connection: string;
  readonly rates: ModelRateBook;
};

/** What a model no card names is charged with, past its rates. */
const unnamed = () => ({
  judge_only: false,
  speeds: { fast: openAiTierMultiplier("fast") },
  us_multiplier: US_MULTIPLIER,
  max_prompt_tokens: null,
});

/**
 * A connection's own rates lead the list. They price only a model no table
 * of the platform's names, so one a table has since named is left out.
 */
export function listModelPrices(
  operators: readonly ConnectionRates[] = [],
): ModelPrice[] {
  const operator = operators.flatMap(({ connection, rates }) =>
    Object.entries(rates)
      .filter(([model]) => !namedByTables(model))
      .map(([model, own]) => ({
        model,
        ...tieredRates(own),
        long_context: [],
        ...unnamed(),
        operator_connection: connection,
      })),
  );
  const claude = Object.entries(CLAUDE_CARDS).map(([model, card]) => ({
    model,
    ...claudeRates(card.standard),
    judge_only: false,
    long_context:
      card.long === undefined
        ? []
        : [
            {
              above_tokens: card.long.aboveTokens,
              inclusive: false,
              ...claudeRates(card.long.rates),
            },
          ],
    speeds: { fast: claudeSpeedMultiplier(card, "fast") },
    us_multiplier: card.geo ? US_MULTIPLIER : null,
    max_prompt_tokens: card.geo ? null : BEFORE_4_6_CONTEXT_TOKENS,
  }));
  const openAi = Object.entries(OPENAI_CARDS).map(([model, card]) => ({
    model,
    ...openAiRates(card.short),
    judge_only: false,
    long_context:
      card.long === undefined
        ? []
        : [
            {
              above_tokens: OPENAI_LONG_CONTEXT_TOKENS,
              inclusive: false,
              ...openAiRates(card.long),
            },
          ],
    speeds: Object.fromEntries(
      ["fast", ...Object.keys(card.speeds)].map((speed) => [
        speed,
        openAiSpeedMultiplier(model, speed),
      ]),
    ),
    us_multiplier: null,
    max_prompt_tokens:
      card.long === undefined ? OPENAI_LONG_CONTEXT_TOKENS : null,
  }));
  // A card past its `until` day names nothing, and the snapshot prices it.
  const tiered = Object.entries(TIERED_CARDS)
    .filter(([model]) => tieredNames(model))
    .map(([model, card]) => ({
      model,
      ...tieredRates(card.base),
      long_context: card.tiers.map((tier) => ({
        above_tokens: tier.boundary,
        inclusive: tier.inclusive,
        ...tieredRates(tier),
      })),
      ...unnamed(),
    }));
  const { tokens, decisions } = liteLlmRows();
  const snapshot = tokens
    .filter(([model]) => !namedByTables(model))
    .map(([model, entry]) => ({
      model,
      ...snapshotRates(model, entry, 0),
      long_context: entry.tiers.map((tier) => ({
        above_tokens: tier.aboveTokens,
        inclusive: false,
        ...snapshotRates(model, tier, tier.aboveTokens + 1),
      })),
      ...unnamed(),
    }));
  const priced = [...claude, ...openAi, ...tiered, ...snapshot];
  const names = new Set(priced.map(({ model }) => model));
  const judgeOnly = decisions
    .filter(([model]) => !names.has(model))
    .map(([model, { input, output }]) => ({
      model,
      input,
      output,
      cache_read: null,
      cache_write: null,
      cache_write_long: null,
      judge_only: true,
      long_context: [],
      speeds: {},
      us_multiplier: null,
      max_prompt_tokens: null,
    }));
  return [
    ...operator,
    ...[...priced, ...judgeOnly].map((row) => ({
      ...row,
      operator_connection: null,
    })),
  ];
}
