/**
 * The price tables as one list, for the console to show: every name a table
 * prices, at the rates a call of that name is charged, in the order a call
 * picks a table (`priceProviderUsage`). Parts no table gives are null.
 */

import type { ModelPrice } from "@werft-ai/contracts";
import {
  BEFORE_4_6_CONTEXT_TOKENS,
  claudeSpeedMultiplier,
  namedByTables,
} from "./model-prices.ts";
import {
  CLAUDE_CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M,
  CLAUDE_CARDS,
  CLAUDE_GEO_PERCENT,
  type ClaudeRates,
} from "./model-prices-claude.ts";
import { liteLlmRows } from "./model-prices-litellm.ts";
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

const tieredRates = (rates: TieredRates): Rates => ({
  input: rates.input,
  output: rates.output,
  cache_read: rates.cacheRead ?? null,
  cache_write: rates.cacheWrite ?? null,
  cache_write_long: rates.cacheWriteLong ?? null,
});

// The snapshot writes a part it has no rate for as 0.
const snapshotRates = (rates: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteLong: number;
}): Rates => ({
  input: rates.input,
  output: rates.output,
  cache_read: rates.cacheRead || null,
  cache_write: rates.cacheWrite || null,
  cache_write_long: rates.cacheWriteLong || null,
});

/** What a model no card names is charged with, past its rates. */
const unnamed = () => ({
  judge_only: false,
  speeds: { fast: openAiTierMultiplier("fast") },
  us_multiplier: US_MULTIPLIER,
  max_prompt_tokens: null,
});

export function listModelPrices(): ModelPrice[] {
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
    .filter(([model]) => tieredNames(model) && !(model in CLAUDE_CARDS))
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
  const tableNames = new Set(tiered.map(({ model }) => model));
  const snapshot = tokens
    .filter(([model]) => !tableNames.has(model) && !namedByTables(model))
    .map(([model, entry]) => ({
      model,
      ...snapshotRates(entry),
      long_context: entry.tiers.map((tier) => ({
        above_tokens: tier.aboveTokens,
        inclusive: false,
        ...snapshotRates(tier),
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
  return [...priced, ...judgeOnly];
}
