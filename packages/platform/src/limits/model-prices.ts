/**
 * What the platform charges a session for one Messages call: the
 * provider's list price per million tokens, by the model the answer names.
 * The platform owns the tables and updates them with its releases, when a
 * model is added or a price changes.
 *
 * A Claude model is priced from `model-prices-claude.ts`: fast mode has its
 * own rates, and each web search adds its per-search fee. US-only inference
 * costs 1.1x on every token rate. An estimate, not a bill: code execution
 * container time is not priced.
 *
 * An OpenAI model, such as a GPT model a LiteLLM connection serves, is priced
 * from `model-prices-openai.ts`.
 *
 * A model neither table names is priced from the LiteLLM snapshot
 * (`model-prices-litellm.ts`), and one that is in none of the three is
 * unknown: its calls have no amount, and no other model's rates stand in.
 */

import {
  CLAUDE_CACHE_WRITE_1H as CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M as CACHE_WRITE_5M,
  CLAUDE_CARDS,
  type ClaudeCard,
  CLAUDE_GEO_PERCENT as GEO_PERCENT,
  WEB_SEARCH_MICRO_USD,
} from "./model-prices-claude.ts";
import {
  liteLlmDecisionRatesFor,
  liteLlmRatesFor,
} from "./model-prices-litellm.ts";

export { PRICE_VERSION } from "./model-prices-litellm.ts";

import {
  OPENAI_CACHE_WRITE_12H,
  OPENAI_CACHE_WRITE_30M,
  TOP_SPEED_MULTIPLIER as OPENAI_TOP_SPEED_MULTIPLIER,
  openAiNames,
  openAiRatesFor,
  openAiSpeedMultiplier,
  openAiTierMultiplier,
} from "./model-prices-openai.ts";

type ModelPrice = {
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
  cacheReadUsdPerMtok: number;
};

function price(input: number, output: number, cacheRead: number): ModelPrice {
  return {
    inputUsdPerMtok: input,
    outputUsdPerMtok: output,
    cacheReadUsdPerMtok: cacheRead,
  };
}

const CARDS = Object.entries(CLAUDE_CARDS);

/**
 * A model from before Claude 4.6 (a card without `geo`) has a 200K window,
 * and its card's rates stop there: an answer that used more came from a
 * provider charging a long-context rate the table does not know.
 */
const BEFORE_4_6_CONTEXT_TOKENS = 200_000;

/**
 * What a speed multiplies a Claude model's rates by. A tier its card does not
 * list, `fast` without fast mode or a name the page does not use, is charged
 * the highest multiple either table has, as the OpenAI table charges one: a
 * budget errs on counting too much, never too little.
 */
export const CLAUDE_UNLISTED_SPEED_MULTIPLIER = Math.max(
  OPENAI_TOP_SPEED_MULTIPLIER,
  ...CARDS.flatMap(([, card]) => (card.fast === undefined ? [] : [card.fast])),
);

function claudeSpeedMultiplier(card: ClaudeCard, speed: string): number {
  if (speed === "standard") return 1;
  return speed === "fast" && card.fast !== undefined
    ? card.fast
    : CLAUDE_UNLISTED_SPEED_MULTIPLIER;
}

/**
 * A call nothing prices: it has no amount, which the ledger stores as 0
 * beside `unknown`. No rate is guessed for it, so no cost limit counts it;
 * a metered session or call makes no such call it can foresee.
 */
const UNPRICED = { costUsd: 0, pricedBy: "unknown" } as const;
/** A model the tables price pays the highest multiplier for a geo none lists. */
const FALLBACK_GEO_PERCENT = Math.max(...Object.values(GEO_PERCENT));

/**
 * For a model the snapshot prices, which neither table names. It may be an
 * OpenAI call, so away from the standard speed every rate is multiplied by
 * the dearest multiple the OpenAI table has for that tier, and a cache write
 * the snapshot does not price costs what the dearer of the two providers
 * charges. A model the Claude table names keeps its own multiples and cache
 * writes.
 */
const NON_CLAUDE_SHORT_WRITE = Math.max(CACHE_WRITE_5M, OPENAI_CACHE_WRITE_30M);
const NON_CLAUDE_LONG_WRITE = Math.max(CACHE_WRITE_1H, OPENAI_CACHE_WRITE_12H);

export type ProviderUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Every cache write, the hour-long ones included. */
  cacheCreationInputTokens: number;
  cacheCreation1hInputTokens: number;
  cacheReadInputTokens: number;
  /** `standard`, `fast`, or whatever else the call named, which is priced high. */
  speed: string;
  /** `global`, `us`, or whatever else, `unknown` included, which is priced high. */
  inferenceGeo: string;
  webSearchRequests: number;
  webFetchRequests: number;
  /** Billed by container time, which the answer does not say: not priced. */
  codeExecutionRequests: number;
  /** The proxy estimated some of it high; the answer did not say. */
  estimated: boolean;
};

/**
 * Which rates priced a call: the platform's tables, the LiteLLM snapshot,
 * none because nothing prices its model (`unknown`), or none because it is
 * charged nothing (`unmetered`, see chargedOn). `fallback` is in rows of releases
 * before the snapshot, which charged such a model the highest rates the
 * tables had; no call is given it now.
 */
export type PricedBy =
  | "table"
  | "litellm"
  | "unknown"
  | "fallback"
  | "unmetered";

/** What prices a metered call today. */
export type PriceSource = "table" | "litellm" | "unknown";

type Priced = { costUsd: number; pricedBy: PriceSource };

/**
 * A gateway may name a model `<provider>/<model>` in its answer. A name that
 * gets no price as it came is priced once more without what is before its
 * first `/`, from the tables and the snapshot alike. Nothing else about a
 * name is normalized.
 */
function priceByModelName(
  usage: ProviderUsage,
  priceNamed: (usage: ProviderUsage) => Priced,
): Priced {
  const named = priceNamed(usage);
  const slash = usage.model.indexOf("/");
  if (named.pricedBy !== "unknown" || slash <= 0) return named;
  return priceNamed({ ...usage, model: usage.model.slice(slash + 1) });
}

export function priceProviderUsage(usage: ProviderUsage): Priced {
  return priceByModelName(usage, priceNamedProviderUsage);
}

function priceNamedProviderUsage(usage: ProviderUsage): Priced {
  // An OpenAI model has no speed or geo to price: its own table decides, and
  // a model or prompt length it does not cover is decided below.
  const openAi = openAiRatesFor(
    usage.model,
    usage.inputTokens +
      usage.cacheCreationInputTokens +
      usage.cacheReadInputTokens,
  );
  if (openAi !== undefined) {
    const longWrites = Math.min(
      usage.cacheCreation1hInputTokens,
      usage.cacheCreationInputTokens,
    );
    const shortWrites = usage.cacheCreationInputTokens - longWrites;
    const tokenCost =
      (usage.inputTokens * openAi.inputUsdPerMtok +
        shortWrites * openAi.inputUsdPerMtok * OPENAI_CACHE_WRITE_30M +
        longWrites * openAi.inputUsdPerMtok * OPENAI_CACHE_WRITE_12H +
        usage.cacheReadInputTokens * openAi.cacheReadUsdPerMtok +
        usage.outputTokens * openAi.outputUsdPerMtok) /
      1_000_000;
    return {
      costUsd:
        // A tier the model's card does not list, or none reported, is
        // priced at the dearest multiple the table knows.
        tokenCost * openAiSpeedMultiplier(usage.model, usage.speed) +
        (usage.webSearchRequests * WEB_SEARCH_MICRO_USD) / 1_000_000,
      pricedBy: "table",
    };
  }
  const card = Object.hasOwn(CLAUDE_CARDS, usage.model)
    ? CLAUDE_CARDS[usage.model]
    : undefined;
  const nonClaude = card === undefined;
  // A model before Claude 4.6 cannot run with `inference_geo` and always
  // pays the global rates; an unknown geo pays the highest multiplier.
  const older = card?.geo === false;
  const geo = older
    ? 100
    : ((Object.hasOwn(GEO_PERCENT, usage.inferenceGeo)
        ? GEO_PERCENT[usage.inferenceGeo]
        : undefined) ?? FALLBACK_GEO_PERCENT);
  const promptTokens =
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens;
  const known =
    card === undefined || (older && promptTokens > BEFORE_4_6_CONTEXT_TOKENS)
      ? undefined
      : card.long !== undefined && promptTokens > card.long.aboveTokens
        ? card.long.rates
        : card.standard;
  // The snapshot fills in only for a model neither table names: one a table
  // names past its card has outgrown rates the platform checked itself.
  const lite =
    nonClaude && !openAiNames(usage.model)
      ? liteLlmRatesFor(usage.model, promptTokens, {
          short: NON_CLAUDE_SHORT_WRITE,
          long: NON_CLAUDE_LONG_WRITE,
        })
      : undefined;
  const rates =
    known ??
    (lite === undefined
      ? undefined
      : price(lite.input, lite.output, lite.cacheRead));
  if (rates === undefined) return UNPRICED;
  // Tokens times a rate, in the order the tables' own multiples have always
  // been applied: another order moves a product's last bit, and with it a
  // charge by a micro-dollar.
  const written = (tokens: number, snapshot: number | undefined, of: number) =>
    snapshot === undefined
      ? tokens * rates.inputUsdPerMtok * of
      : tokens * snapshot;
  const speedMultiplier =
    card === undefined
      ? openAiTierMultiplier(usage.speed)
      : claudeSpeedMultiplier(card, usage.speed);
  const oneHour = Math.min(
    usage.cacheCreation1hInputTokens,
    usage.cacheCreationInputTokens,
  );
  const perMtok =
    usage.inputTokens * rates.inputUsdPerMtok +
    written(
      usage.cacheCreationInputTokens - oneHour,
      lite?.cacheWrite,
      nonClaude ? NON_CLAUDE_SHORT_WRITE : CACHE_WRITE_5M,
    ) +
    written(
      oneHour,
      lite?.cacheWriteLong,
      nonClaude ? NON_CLAUDE_LONG_WRITE : CACHE_WRITE_1H,
    ) +
    usage.cacheReadInputTokens * rates.cacheReadUsdPerMtok +
    usage.outputTokens * rates.outputUsdPerMtok;
  return {
    costUsd:
      ((perMtok * speedMultiplier * geo) / 100 +
        usage.webSearchRequests * WEB_SEARCH_MICRO_USD) /
      1_000_000,
    pricedBy: known === undefined ? "litellm" : "table",
  };
}

/** The network a call's connection is on, as connectionNetworkOf reads it. */
export type CallNetwork = "public" | "private";

type Charged = { costUsd: number; pricedBy: PriceSource | "unmetered" };

const UNMETERED = { costUsd: 0, pricedBy: "unmetered" } as const;

/**
 * What a call is charged on its connection, once priced by its model:
 * nothing on one that declared `billing: none`, nor, inside the operator's
 * network, for a model nothing prices, which is the operator's own to serve
 * and has no list price. A model of no price on a public endpoint stays
 * `unknown`, which a metered session never calls.
 */
export function chargedOn(
  priced: { costUsd: number; pricedBy: PriceSource },
  connection: { unmetered: boolean; network: CallNetwork },
): Charged {
  return connection.unmetered ||
    (priced.pricedBy === "unknown" && connection.network === "private")
    ? UNMETERED
    : priced;
}

/** How a connection charges one of its models, as an operator sets it. */
export type ModelBilling = "per_token" | "none";

/**
 * Why a model is charged as it is: the price data's own source (`table`,
 * `litellm`); a model none prices, free inside the operator's network
 * (`private_unlisted`) and never called on a public one (`unpriced`); or the
 * operator's word, set for the model (`admin`) or carried from a definition
 * that declared the whole connection `billing: none` (`admin_carried`).
 */
export type ModelBillingBasis =
  | "table"
  | "litellm"
  | "private_unlisted"
  | "unpriced"
  | "admin"
  | "admin_carried";

/** One call's worth of tokens, to ask the price data whether it names a model. */
const probeOf = (model: string): ProviderUsage => ({
  model,
  inputTokens: 1,
  outputTokens: 1,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "global",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
});

/**
 * A connection row's per-model charges as calls read them, from the stored
 * `{ <model>: { billing, … } }`. An entry in another shape, as a later image
 * may write, says nothing: its model is charged by the definition.
 */
export function storedModelBillings(
  stored: unknown,
): Record<string, ModelBilling> {
  if (stored === null || typeof stored !== "object") return {};
  return Object.fromEntries(
    Object.entries(stored).flatMap(([model, set]) => {
      const billing = (set as { billing?: unknown } | null)?.billing;
      return billing === "none" || billing === "per_token"
        ? [[model, billing]]
        : [];
    }),
  );
}

/** Whether the tables or the snapshot price `model`: one with a list price. */
export function hasListPrice(model: string): boolean {
  return priceProviderUsage(probeOf(model)).pricedBy !== "unknown";
}

/** Whether the platform's own tables price `model`, as a call of it is priced. */
function hasTablePrice(model: string): boolean {
  return priceProviderUsage(probeOf(model)).pricedBy === "table";
}

/**
 * Whether the operator's word makes a call of `model` cost nothing: the
 * model's own setting, else the definition's `billing`. What chargedOn takes
 * as `unmetered`.
 */
export function operatorUnmetered(
  model: string,
  connection: {
    billing?: ModelBilling | undefined;
    billingOverrides?: Readonly<Record<string, ModelBilling>> | undefined;
  },
): boolean {
  const own = connection.billingOverrides?.[model];
  return (own ?? connection.billing) === "none";
}

/**
 * The models of `models` the price data prices that the operator's word
 * makes cost nothing on the connection: what a write that leaves them so
 * warns of and records.
 */
export function paidModelsZeroed(
  models: readonly string[],
  connection: Parameters<typeof operatorUnmetered>[1],
): string[] {
  return models.filter(
    (model) => operatorUnmetered(model, connection) && hasListPrice(model),
  );
}

/**
 * Why `model` may not be set to `billing` on a connection on `network`, or
 * null when it may: nothing outside the operator's network is free, and a
 * model the price data does not price has no rates to charge per token
 * unless the operator gives its own. A model the tables price keeps the
 * tables' rates: one typed lower would let calls past a cost limit.
 */
export function modelBillingRefusal(
  model: string,
  billing: ModelBilling,
  network: CallNetwork,
  hasRates = false,
): string | null {
  if (billing === "none" && network === "public") {
    return "billing none needs an endpoint on the internal network";
  }
  if (hasRates) {
    if (billing !== "per_token") return "rates need billing per_token";
    if (hasTablePrice(model)) {
      return "rates are refused for a model the price tables price";
    }
    return null;
  }
  if (billing === "per_token" && !hasListPrice(model)) {
    return "per_token needs a model the price tables price";
  }
  return null;
}

/** What a call of `model` on the connection is charged as, and why. */
export function modelBillingOf(
  model: string,
  connection: {
    billing?: ModelBilling | undefined;
    billingOverrides?: Readonly<Record<string, ModelBilling>> | undefined;
    network: CallNetwork;
  },
): { billing: ModelBilling; basis: ModelBillingBasis } {
  const unmetered = operatorUnmetered(model, connection);
  const charged = chargedOn(priceProviderUsage(probeOf(model)), {
    unmetered,
    network: connection.network,
  });
  const billing = charged.pricedBy === "unmetered" ? "none" : "per_token";
  if (connection.billingOverrides?.[model] !== undefined) {
    return { billing, basis: "admin" };
  }
  if (unmetered) return { billing, basis: "admin_carried" };
  switch (charged.pricedBy) {
    case "unmetered":
      return { billing, basis: "private_unlisted" };
    case "unknown":
      return { billing, basis: "unpriced" };
    default:
      return { billing, basis: charged.pricedBy };
  }
}

/**
 * A call's settlement: the dearer of what the model that answered costs and
 * what the model the request asked for would have. An endpoint is free to
 * answer under any name, and one that names a cheap model in place of the
 * one it ran would otherwise settle at the cheap one's rates.
 *
 * On a public endpoint, a call either model has no price for is `unknown`
 * and has no amount: the other model's price is not taken for it. Inside
 * the operator's network a relay may name a priced model by an alias of its
 * own, in the request or in the answer: the call is charged at whichever
 * name a table prices, and costs nothing only when neither does.
 */
export function priceSettledUsage(
  usage: ProviderUsage,
  requestModel: string | null,
  network: CallNetwork,
): Charged {
  const answered = priceProviderUsage(usage);
  const asked =
    requestModel === null || requestModel === usage.model
      ? answered
      : priceProviderUsage({ ...usage, model: requestModel });
  const priced = [answered, asked].filter(
    ({ pricedBy }) => pricedBy !== "unknown",
  );
  if (network === "private" && priced.length === 0) return UNMETERED;
  if (network === "public" && priced.length < 2) return UNPRICED;
  return priced.reduce((dearer, next) =>
    next.costUsd > dearer.costUsd ? next : dearer,
  );
}

/** A reported call's charge on its connection: see chargedOn. */
export function chargeSettledUsage(
  usage: ProviderUsage,
  call: {
    unmetered: boolean;
    network: CallNetwork;
    requestModel: string | null;
  },
): Charged {
  return call.unmetered
    ? UNMETERED
    : priceSettledUsage(usage, call.requestModel, call.network);
}

/**
 * The achievement judge's models, priced apart from any session: Luna
 * charges its input and nothing for its answer: a `/v1/decisions` output is
 * not billed (#1702, https://developers.openai.com/api/docs/guides/decisions).
 * The $0.50 on the general price card is the rate of an ordinary call.
 */
export const JUDGE_MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "gpt-6-luna": price(0.1, 0, 0),
};

/**
 * One judgment call: the table, then the snapshot's judgment models. A
 * model in neither has no amount.
 */
export function priceJudgmentUsage(usage: ProviderUsage): Priced {
  return priceByModelName(usage, priceNamedJudgmentUsage);
}

function priceNamedJudgmentUsage(usage: ProviderUsage): Priced {
  const known = Object.hasOwn(JUDGE_MODEL_PRICES, usage.model)
    ? JUDGE_MODEL_PRICES[usage.model]
    : undefined;
  const lite =
    known === undefined ? liteLlmDecisionRatesFor(usage.model) : undefined;
  const rates =
    known ??
    (lite === undefined ? undefined : price(lite.input, lite.output, 0));
  if (rates === undefined) return UNPRICED;
  const input =
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens;
  return {
    costUsd:
      (input * rates.inputUsdPerMtok +
        usage.outputTokens * rates.outputUsdPerMtok) /
      1_000_000,
    pricedBy: known === undefined ? "litellm" : "table",
  };
}
