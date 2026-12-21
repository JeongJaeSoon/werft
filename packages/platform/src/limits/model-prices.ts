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
 * A model neither table names, on a provider route whose rates change with
 * the prompt's length, is priced from `model-prices-tiered.ts`; on a route
 * whose rates do not, from `model-prices-route.ts`.
 *
 * A model no table names is priced from the rates an operator set for
 * it on the call's connection, else from the LiteLLM snapshot
 * (`model-prices-litellm.ts`), and one none of them prices is unknown: its
 * calls have no amount, and no other model's rates stand in.
 */

import { type ModelRates, modelRatesSchema } from "@werft-ai/contracts";
import {
  CLAUDE_CACHE_WRITE_1H as CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M as CACHE_WRITE_5M,
  CLAUDE_CARDS,
  type ClaudeCard,
  CLAUDE_GEO_PERCENT as GEO_PERCENT,
  WEB_SEARCH_MICRO_USD,
} from "./model-prices-claude.ts";
import {
  type LiteLlmRates,
  liteLlmDecisionRatesFor,
  liteLlmRatesFor,
  PRICE_VERSION,
} from "./model-prices-litellm.ts";

export { PRICE_VERSION };

import {
  OPENAI_CACHE_WRITE_12H,
  OPENAI_CACHE_WRITE_30M,
  OPENAI_LONG_CONTEXT_TOKENS,
  TOP_SPEED_MULTIPLIER as OPENAI_TOP_SPEED_MULTIPLIER,
  openAiNames,
  openAiRatesFor,
  openAiSpeedMultiplier,
  openAiTierMultiplier,
} from "./model-prices-openai.ts";
import { routeNames, routeRatesFor } from "./model-prices-route.ts";
import {
  type TieredRates,
  tieredNames,
  tieredRatesFor,
} from "./model-prices-tiered.ts";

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
 * Which rates priced a call: the platform's tables, an operator's own
 * (`admin`), the LiteLLM snapshot, none because nothing prices its model
 * (`unknown`), or none because it is charged nothing (`unmetered`, see
 * chargedOn). `fallback` is in rows of releases before the snapshot, which
 * charged such a model the highest rates the tables had; no call is given
 * it now.
 */
export type PricedBy =
  | "table"
  | "admin"
  | "litellm"
  | "unknown"
  | "fallback"
  | "unmetered";

/** What prices a metered call today. */
export type PriceSource = "table" | "admin" | "litellm" | "unknown";

/** `ratesSetAt`: when the operator set the rates that priced an `admin` call. */
type Priced = { costUsd: number; pricedBy: PriceSource; ratesSetAt?: string };

/**
 * An operator's rates for one model no price table names, in USD per
 * million tokens, and when they were set. A cache part left out is charged
 * from `input`, as the snapshot's empty parts are.
 */
export type OperatorRates = {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWriteLong?: number;
  setAt: string;
};

/** A connection's operator rates by model name. */
export type ModelRateBook = Readonly<Record<string, OperatorRates>>;

/**
 * A connection row's operator rates as calls read them, from the stored
 * `{ <model>: { billing: "per_token", rates, changed_at } }`. An entry
 * without valid rates, or set to anything but `per_token`, gives none.
 */
export function storedModelRates(stored: unknown): ModelRateBook {
  if (stored === null || typeof stored !== "object") return {};
  return Object.fromEntries(
    Object.entries(stored).flatMap(([model, set]) => {
      const entry = set as {
        billing?: unknown;
        rates?: unknown;
        changed_at?: unknown;
      } | null;
      if (entry?.billing !== "per_token") return [];
      const parsed = modelRatesSchema.safeParse(entry.rates);
      if (!parsed.success) return [];
      const rates = parsed.data;
      const part = (name: string, value: string | undefined) =>
        value === undefined ? {} : { [name]: Number(value) };
      const own: OperatorRates = {
        input: Number(rates.input),
        output: Number(rates.output),
        ...part("cacheRead", rates.cache_read),
        ...part("cacheWrite", rates.cache_write),
        ...part("cacheWriteLong", rates.cache_write_long),
        setAt: typeof entry.changed_at === "string" ? entry.changed_at : "",
      };
      return [[model, own]];
    }),
  );
}

/** The price data a call names: an `admin` call, the time its rates were set. */
export function priceVersionOf(priced: {
  pricedBy: string;
  ratesSetAt?: string | undefined;
}): string {
  return priced.pricedBy === "admin"
    ? `admin@${priced.ratesSetAt ?? ""}`
    : PRICE_VERSION;
}

/**
 * An operator's rates with every part filled as the snapshot's are: a cache
 * read at the input rate, a cache write at the dearer provider's multiple of
 * it, and no write below plain input, nor a long-lived one below a short one
 * or a read (a reserve counts every prompt token as the longest-lived write).
 */
function operatorRatesFor(book: ModelRateBook | undefined, model: string) {
  const own =
    book !== undefined && Object.hasOwn(book, model) ? book[model] : undefined;
  return own === undefined
    ? undefined
    : { ...filledRates(own), setAt: own.setAt };
}

/** Rates with every part a page or an operator left out filled, as above. */
function filledRates(own: TieredRates) {
  const cacheRead = own.cacheRead ?? own.input;
  const cacheWrite = Math.max(
    own.input,
    own.cacheWrite ?? own.input * NON_CLAUDE_SHORT_WRITE,
  );
  return {
    input: own.input,
    output: own.output,
    cacheRead,
    cacheWrite,
    cacheWriteLong: Math.max(
      cacheWrite,
      cacheRead,
      own.cacheWriteLong ?? own.input * NON_CLAUDE_LONG_WRITE,
    ),
  };
}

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

/** `rates`: the operator's on the call's connection, for a model no table names. */
export function priceProviderUsage(
  usage: ProviderUsage,
  rates?: ModelRateBook,
): Priced {
  return priceByModelName(usage, (named) =>
    priceNamedProviderUsage(named, rates),
  );
}

function priceNamedProviderUsage(
  usage: ProviderUsage,
  book: ModelRateBook | undefined,
): Priced {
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
  // The tiered and route tables, an operator's rates, else the snapshot, fill
  // in only for a model neither card table names: one a table names past its
  // card has outgrown rates the platform checked itself.
  const unnamed = nonClaude && !openAiNames(usage.model);
  const tiered = unnamed
    ? tieredRatesFor(usage.model, promptTokens)
    : undefined;
  const listed = tiered ?? (unnamed ? routeRatesFor(usage.model) : undefined);
  const own =
    unnamed && listed === undefined
      ? operatorRatesFor(book, usage.model)
      : undefined;
  const lite =
    listed !== undefined
      ? filledRates(listed)
      : unnamed && own === undefined
        ? liteLlmRatesFor(usage.model, promptTokens, {
            short: NON_CLAUDE_SHORT_WRITE,
            long: NON_CLAUDE_LONG_WRITE,
          })
        : own;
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
  const costUsd =
    ((perMtok * speedMultiplier * geo) / 100 +
      usage.webSearchRequests * WEB_SEARCH_MICRO_USD) /
    1_000_000;
  if (known !== undefined || listed !== undefined) {
    return { costUsd, pricedBy: "table" };
  }
  return own === undefined
    ? { costUsd, pricedBy: "litellm" }
    : { costUsd, pricedBy: "admin", ratesSetAt: own.setAt };
}

/** The network a call's connection is on, as connectionNetworkOf reads it. */
export type CallNetwork = "public" | "private";

type Charged = {
  costUsd: number;
  pricedBy: PriceSource | "unmetered";
  ratesSetAt?: string;
};

const UNMETERED = { costUsd: 0, pricedBy: "unmetered" } as const;

/**
 * What a call is charged on its connection, once priced by its model:
 * nothing on one that declared `billing: none`, nor, inside the operator's
 * network, for a model nothing prices, which is the operator's own to serve
 * and has no list price. A model of no price on a public endpoint stays
 * `unknown`, which a metered session never calls.
 */
export function chargedOn(
  priced: Priced,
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
    rates?: ModelRateBook | undefined;
    network: CallNetwork;
  },
): { billing: ModelBilling; basis: ModelBillingBasis } {
  const unmetered = operatorUnmetered(model, connection);
  const charged = chargedOn(
    priceProviderUsage(probeOf(model), connection.rates),
    { unmetered, network: connection.network },
  );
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

/** The snapshot's lookup, the module's own unless a test hands its rows. */
export type SnapshotLookup = typeof liteLlmRatesFor;

const SNAPSHOT_WRITES = {
  short: NON_CLAUDE_SHORT_WRITE,
  long: NON_CLAUDE_LONG_WRITE,
};

/**
 * Whether a table names `model` exactly as it is spelled. A name past a
 * prefix (`azure/claude-…`) is a route no page confirmed: its calls are
 * priced as the snapshot does, so migrate carries that price.
 */
function namedByTables(model: string): boolean {
  return (
    Object.hasOwn(CLAUDE_CARDS, model) ||
    openAiNames(model) ||
    tieredNames(model) ||
    routeNames(model)
  );
}

const RATE_PARTS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cacheWriteLong",
] as const;

/**
 * The snapshot's rates for `model`, every part filled, by the name, else
 * by the name past its first `/`, as a call is priced. None for a model a
 * table names as spelled, whatever the snapshot says: without the snapshot
 * its calls go to the table. A name the snapshot has no row for, whose rest
 * a table names, is priced by that table, not the snapshot's row for the
 * rest. `prompt_tiers` when the rates change with the prompt's length,
 * which an operator's rates cannot say.
 */
function snapshotRatesOf(
  model: string,
  lookup: SnapshotLookup,
): LiteLlmRates | "prompt_tiers" | undefined {
  if (namedByTables(model)) return undefined;
  const slash = model.indexOf("/");
  const past = slash > 0 ? model.slice(slash + 1) : undefined;
  const at = (promptTokens: number) =>
    lookup(model, promptTokens, SNAPSHOT_WRITES) ??
    (past === undefined || namedByTables(past)
      ? undefined
      : lookup(past, promptTokens, SNAPSHOT_WRITES));
  const shortest = at(0);
  const longest = at(Number.MAX_SAFE_INTEGER);
  if (shortest === undefined || longest === undefined) return undefined;
  return RATE_PARTS.some((part) => shortest[part] !== longest[part])
    ? "prompt_tiers"
    : shortest;
}

/** Whether migrate leaves `model` uncarried for its prompt-length tiers. */
export function snapshotPromptTiers(
  model: string,
  lookup: SnapshotLookup = liteLlmRatesFor,
): boolean {
  return snapshotRatesOf(model, lookup) === "prompt_tiers";
}

/**
 * USD per million tokens as the contract spells it, rounded up to the
 * micro-dollar: never below the snapshot's rate. A product's last bit is
 * rounded away first, so 0.1 × 1.25 stays 0.125.
 */
function usdPerMtokText(usd: number): string {
  const micro = Math.ceil(Math.round(usd * 1e9) / 1e3);
  const fraction = String(micro % 1e6)
    .padStart(6, "0")
    .replace(/0+$/, "");
  const whole = String(Math.floor(micro / 1e6));
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

/** What migrate carries into one connection and what it leaves out. */
export type SnapshotCarry = {
  rates: Record<string, ModelRates>;
  /** Listed models left out for their prompt-length tiers. */
  notCarried: string[];
};

/**
 * The snapshot's rates migrate writes as one connection's operator rates,
 * once, before a release without the snapshot: each listed model the
 * snapshot prices, and each listed name the snapshot does not know that
 * calls asked for while the answer named a model it does (`answered`, by
 * the name asked), at the dearest part of those answers. None for a model
 * the operator set (`set`), on a connection that charges nothing, or
 * priced by prompt length: those are named in `notCarried`.
 */
export function snapshotCarryFor(
  connection: {
    billing?: ModelBilling | undefined;
    models: readonly string[];
    set: ReadonlySet<string>;
  },
  answered: ReadonlyMap<string, readonly string[]>,
  lookup: SnapshotLookup = liteLlmRatesFor,
): SnapshotCarry {
  const carry: SnapshotCarry = { rates: {}, notCarried: [] };
  if (connection.billing === "none") return carry;
  for (const model of new Set(connection.models)) {
    if (connection.set.has(model) || namedByTables(model)) continue;
    const slash = model.indexOf("/");
    // No row, and a table names the rest: a call is priced by that table, so
    // not even an answer's snapshot rates are carried over it.
    if (
      slash > 0 &&
      namedByTables(model.slice(slash + 1)) &&
      lookup(model, 0, SNAPSHOT_WRITES) === undefined
    ) {
      continue;
    }
    const own = snapshotRatesOf(model, lookup);
    const found =
      own === undefined
        ? (answered.get(model) ?? []).flatMap((name) => {
            const rates = snapshotRatesOf(name, lookup);
            return rates === undefined ? [] : [rates];
          })
        : [own];
    if (found.length === 0) continue;
    if (found.includes("prompt_tiers")) {
      carry.notCarried.push(model);
      continue;
    }
    const dearest = (found as LiteLlmRates[]).reduce((a, b) => ({
      input: Math.max(a.input, b.input),
      output: Math.max(a.output, b.output),
      cacheRead: Math.max(a.cacheRead, b.cacheRead),
      cacheWrite: Math.max(a.cacheWrite, b.cacheWrite),
      cacheWriteLong: Math.max(a.cacheWriteLong, b.cacheWriteLong),
    }));
    carry.rates[model] = carriedRates(dearest);
  }
  return carry;
}

/**
 * Rates as an operator's, leaving out a cache part operatorRatesFor fills
 * to the same number: it fills as the snapshot does, so the carried model
 * costs to the bit what it did, where a part spelled out would round.
 */
function carriedRates(rates: LiteLlmRates): ModelRates {
  const text: Record<string, string> = {
    input: usdPerMtokText(rates.input),
    output: usdPerMtokText(rates.output),
  };
  const own: OperatorRates = {
    input: Number(text.input),
    output: 0,
    setAt: "",
  };
  // In order: a long-lived write's fill reads the read and the write.
  for (const [name, part] of [
    ["cache_read", "cacheRead"],
    ["cache_write", "cacheWrite"],
    ["cache_write_long", "cacheWriteLong"],
  ] as const) {
    if (rates[part] === operatorRatesFor({ own }, "own")?.[part]) continue;
    text[name] = usdPerMtokText(rates[part]);
    own[part] = Number(text[name]);
  }
  return modelRatesSchema.parse(text);
}

/**
 * A call's settlement: the dearer of what the model that answered costs and
 * what the model the request asked for would have. An endpoint is free to
 * answer under any name, and one that names a cheap model in place of the
 * one it ran would otherwise settle at the cheap one's rates.
 *
 * On a public endpoint, a call either model has no price for is `unknown`
 * and has no amount: the other model's price is not taken for it, unless
 * the operator set rates for the model the request asked for, which the
 * operator vouches for whatever the answer is named. Inside the operator's
 * network a relay may name a priced model by an alias of its own, in the
 * request or in the answer: the call is charged at whichever name a table
 * or the operator's rates price, and costs nothing only when neither does.
 * `rates` are the operator's on the call's connection.
 */
export function priceSettledUsage(
  usage: ProviderUsage,
  requestModel: string | null,
  network: CallNetwork,
  rates?: ModelRateBook,
): Charged {
  const answered = priceProviderUsage(usage, rates);
  const asked =
    requestModel === null || requestModel === usage.model
      ? answered
      : priceProviderUsage({ ...usage, model: requestModel }, rates);
  const priced = [answered, asked].filter(
    ({ pricedBy }) => pricedBy !== "unknown",
  );
  if (network === "private" && priced.length === 0) return UNMETERED;
  if (network === "public" && priced.length < 2 && asked.pricedBy !== "admin") {
    return UNPRICED;
  }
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
    rates?: ModelRateBook | undefined;
  },
): Charged {
  return call.unmetered
    ? UNMETERED
    : priceSettledUsage(usage, call.requestModel, call.network, call.rates);
}

/**
 * The achievement judge's models, priced apart from any session: Luna
 * charges its input and nothing for its answer: a `/v1/decisions` output is
 * not billed (#1702, https://developers.openai.com/api/docs/guides/decisions).
 * The $0.50 on the general price card is the rate of an ordinary call.
 * A cache write bills at the general card's rate, above plain input, and a
 * prompt past the long-context threshold pays `long` on all its input.
 */
export const JUDGE_MODEL_PRICES: Readonly<
  Record<
    string,
    { source: string; checked: string; short: ModelPrice; long: ModelPrice }
  >
> = {
  "gpt-6-luna": {
    source: "https://developers.openai.com/api/docs/pricing",
    checked: "2026-12-21",
    short: price(0.1, 0, 0),
    long: price(0.2, 0, 0),
  },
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
  const promptTokens =
    usage.inputTokens +
    usage.cacheCreationInputTokens +
    usage.cacheReadInputTokens;
  const rates =
    known === undefined
      ? lite && price(lite.input, lite.output, 0)
      : promptTokens > OPENAI_LONG_CONTEXT_TOKENS
        ? known.long
        : known.short;
  if (rates === undefined) return UNPRICED;
  const input =
    usage.inputTokens +
    usage.cacheCreationInputTokens *
      (known === undefined ? 1 : OPENAI_CACHE_WRITE_30M) +
    usage.cacheReadInputTokens;
  return {
    costUsd:
      (input * rates.inputUsdPerMtok +
        usage.outputTokens * rates.outputUsdPerMtok) /
      1_000_000,
    pricedBy: known === undefined ? "litellm" : "table",
  };
}
