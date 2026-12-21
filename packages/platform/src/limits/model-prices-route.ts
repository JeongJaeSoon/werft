/**
 * What a call is charged per million tokens on a provider route whose rate
 * does not change with the prompt's length, for a model by the name the route
 * gives it: an Azure deployment (`azure/gpt-5.6-sol`), a Vertex AI model
 * (`vertex_ai/claude-opus-5`), a reseller (`kyma/claude-opus-5`). The routes
 * whose rates do change with length are in `model-prices-tiered.ts`; a name is
 * in one table or the other, never both. Each row was read from the route's
 * own price page (`source`) on the day it names (`checked`), none from the
 * LiteLLM snapshot.
 *
 * A name is looked up as it is; the caller tries it once more without what
 * is before its first `/`, as for the other tables. A name the Claude or
 * OpenAI table names is priced there first, so it is not repeated here.
 *
 * `cacheWrite` is the five-minute rate and `cacheWriteLong` the one-hour one;
 * a part the page gives no rate for is left out and charged from the input
 * rate, as the snapshot's empty parts are.
 *
 * The rows are checked against `rowsSchema` when the module loads, so a typo
 * that would undercharge (a zero input or output rate) fails the process
 * instead of the bill.
 */

import { z } from "zod";

const listedUsdPerMtok = z.number().finite().positive();

const rowSchema = z.strictObject({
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

const routeRowsSchema = z.record(z.string().min(1), rowSchema);

export type RouteRow = z.infer<typeof rowSchema>;

/** USD per million tokens; a part left out has no rate on the page. */
export type RouteRates = Pick<
  RouteRow,
  "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWriteLong"
>;

/** Input, output, then cache read, five-minute and one-hour cache writes. */
type Parts = [
  input: number,
  output: number,
  cacheRead?: number,
  cacheWrite?: number,
  cacheWriteLong?: number,
];

const CHECKED = "2026-12-18";

type Shared = {
  /** One page for every row, or the page a row's own name leads to. */
  source: string | ((name: string) => string);
  note: string;
  /** The day the pages were read, for rows read after the others. */
  checked?: string;
};

/** Rows read from the same pages, each its rates in `Parts` order. */
function rows(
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
          checked: shared.checked ?? CHECKED,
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

/** The page of a model named `<route>/<model>` under `base`. */
const pageOf = (base: string) => (name: string) =>
  `${base}${name.slice(name.indexOf("/") + 1)}`;

const ANTHROPIC_FOUNDRY =
  "https://platform.claude.com/docs/en/about-claude/pricing#claude-in-microsoft-foundry-pricing";
const AZURE_GPT5 =
  "https://prices.azure.com/api/retail/prices?currencyCode=USD&$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT5%27";
const AZURE_GPT6 =
  "https://prices.azure.com/api/retail/prices?currencyCode=USD&$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT6%27";
const AZURE_METERS =
  "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20contains(meterName,%27";
const MODEL_GARDEN =
  "https://cloud.google.com/model-garden/partner-models/pricing";

const AZURE_GLOBAL = "Azure Global Standard deployment";
const AZURE_VERSION =
  "Azure meters do not split by model version, so the base model's rates stand for the dated name";
const FOUNDRY_CLAUDE =
  "Global Standard deployment; Foundry bills a Claude model at the standard Claude rates (Anthropic's pricing page)";
const VERTEX_GLOBAL =
  "Vertex AI Global endpoint, every prompt length at one rate; multi-region and regional endpoints cost 10% more";

/** Names are the route's own, so a row is never found by its model's bare name. */
export const ROUTE_ROWS: Readonly<Record<string, RouteRow>> = {
  ...rows(
    {
      source: pageOf("https://aihubmix.com/model/"),
      note: "AIHubMix reseller price, the same on its model page and public models API",
    },
    {
      "aihubmix/claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "aihubmix/claude-haiku-4-5": [1.1, 5.5, 0.11, 1.375, 2.2],
      "aihubmix/claude-opus-5": [5, 25, 0.5, 6.25, 10],
      "aihubmix/claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
      "aihubmix/gpt-5.3-codex": [1.75, 14, 0.175],
      "aihubmix/gpt-5.4-mini": [0.75, 4.5, 0.075],
      "aihubmix/gpt-5.4-nano": [0.2, 1.25, 0.02],
    },
  ),
  ...rows(
    {
      source: AZURE_GPT6,
      note: `${AZURE_GLOBAL}; Data Zone and Regional rates differ`,
    },
    { "azure/chat-latest": [5, 30, 0.5] },
  ),
  ...rows(
    {
      source: AZURE_GPT5,
      note: `${AZURE_GLOBAL}; Data Zone and Regional rates differ`,
    },
    {
      "azure/gpt-5.1": [1.25, 10, 0.125],
      "azure/gpt-5.2": [1.75, 14, 0.175],
      "azure/gpt-5.2-pro": [21, 168],
      "azure/gpt-5.3-codex": [1.75, 14, 0.175],
      "azure/gpt-5.4-mini": [0.75, 4.5, 0.075],
      "azure/gpt-5.4-nano": [0.2, 1.25, 0.02],
    },
  ),
  ...rows(
    {
      source: AZURE_GPT5,
      note: `${AZURE_GLOBAL}; ${AZURE_VERSION}`,
    },
    {
      "azure/gpt-5.1-2025-11-13": [1.25, 10, 0.125],
      "azure/gpt-5.2-2025-12-11": [1.75, 14, 0.175],
      "azure/gpt-5.2-pro-2025-12-11": [21, 168],
      "azure/gpt-5.4-mini-2026-03-17": [0.75, 4.5, 0.075],
      "azure/gpt-5.4-nano-2026-03-17": [0.2, 1.25, 0.02],
    },
  ),
  ...rows(
    {
      source: ANTHROPIC_FOUNDRY,
      note: FOUNDRY_CLAUDE,
    },
    {
      "azure_ai/claude-fable-5": [10, 50, 1, 12.5, 20],
      "azure_ai/claude-fable-5-1": [10, 50, 0.25, 12.5, 20],
      "azure_ai/claude-fable-5-2": [8, 40, 0.2, 10, 16],
      "azure_ai/claude-haiku-4-5": [1, 5, 0.1, 1.25, 2],
      "azure_ai/claude-mythos-5-1": [10, 50, 0.25, 12.5, 20],
      "azure_ai/claude-mythos-5-2": [8, 40, 0.2, 10, 16],
      "azure_ai/claude-opus-4-5": [5, 25, 0.5, 6.25, 10],
      "azure_ai/claude-opus-4-6": [5, 25, 0.5, 6.25, 10],
      "azure_ai/claude-opus-4-7": [5, 25, 0.5, 6.25, 10],
      "azure_ai/claude-opus-4-8": [5, 25, 0.5, 6.25, 10],
      "azure_ai/claude-opus-5": [5, 25, 0.5, 6.25, 10],
      "azure_ai/claude-opus-5-5": [4, 20, 0.2, 5, 8],
      "azure_ai/claude-sonnet-4-6": [3, 15, 0.3, 3.75, 6],
      "azure_ai/claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
      "azure_ai/claude-sonnet-5-5": [2, 10, 0.1, 2.5, 4],
    },
  ),
  ...rows(
    {
      source: `${AZURE_METERS}5.4%20mini%27)`,
      note: `${AZURE_GLOBAL}; Data Zone costs 1.1x`,
    },
    { "azure_ai/gpt-5.4-mini": [0.75, 4.5, 0.075] },
  ),
  ...rows(
    {
      source: `${AZURE_METERS}5.4%20mini%27)`,
      note: `${AZURE_GLOBAL}; ${AZURE_VERSION}`,
    },
    { "azure_ai/gpt-5.4-mini-2026-03-17": [0.75, 4.5, 0.075] },
  ),
  ...rows(
    {
      source: `${AZURE_METERS}5.4%20nano%27)`,
      note: `${AZURE_GLOBAL}; Data Zone costs 1.1x`,
    },
    { "azure_ai/gpt-5.4-nano": [0.2, 1.25, 0.02] },
  ),
  ...rows(
    {
      source: `${AZURE_METERS}5.4%20nano%27)`,
      note: `${AZURE_GLOBAL}; ${AZURE_VERSION}`,
    },
    { "azure_ai/gpt-5.4-nano-2026-03-17": [0.2, 1.25, 0.02] },
  ),
  ...rows(
    {
      source: "https://www.hostinger.com/ai-router",
      note: "Hostinger AI Router public All models table, no region pinned; cache rates from the page's embedded data (__NUXT_DATA__) as of 2026-12-21, not in the shown table",
      checked: "2026-12-21",
    },
    {
      "hostinger_router/claude-sonnet-5": [2.4, 12, 0.24, 3, 5.28],
      "hostinger_router/gpt-5.2": [2.1, 16.8, 0.216, 2.1, 2.1],
    },
  ),
  ...rows(
    {
      source: pageOf("https://kymaapi.com/models/"),
      note: "Kyma list price on its model page and public models API, one rate for every prompt length; no cache write rate listed",
    },
    {
      "kyma/claude-haiku-4-5": [1.35, 6.75, 0.135],
      "kyma/claude-opus-4-7": [6.75, 33.75, 0.675],
      "kyma/claude-opus-5": [6.75, 33.75, 0.675],
      "kyma/claude-sonnet-4-6": [4.05, 20.25, 0.405],
      "kyma/claude-sonnet-5": [2.7, 13.5, 0.27],
      "kyma/gpt-5.6-luna": [0.2944, 1.767, 0.027],
      "kyma/gpt-5.6-sol": [5.4, 27, 0.675],
      "kyma/gpt-5.6-terra": [2.7, 16.2, 0.27],
      "kyma/gpt-6-astra": [13.5, 67.5, 1.35],
    },
  ),
  ...rows(
    {
      source: pageOf("https://kymaapi.com/models/"),
      note: "Kyma list price on its model page and public models API; the model has no cache listed",
    },
    { "kyma/claude-fable-5": [13.5, 67.5] },
  ),
  ...rows(
    {
      source: MODEL_GARDEN,
      note: `${VERTEX_GLOBAL}; 5-minute and 1-hour cache writes`,
    },
    {
      "vertex_ai/claude-fable-5": [10, 50, 1, 12.5, 20],
      "vertex_ai/claude-fable-5-1": [10, 50, 0.25, 12.5, 20],
      "vertex_ai/claude-fable-5-2": [8, 40, 0.2, 10, 16],
      "vertex_ai/claude-haiku-4-5": [1, 5, 0.1, 1.25, 2],
      "vertex_ai/claude-opus-4-6": [5, 25, 0.5, 6.25, 10],
      "vertex_ai/claude-opus-4-7": [5, 25, 0.5, 6.25, 10],
      "vertex_ai/claude-opus-4-8": [5, 25, 0.5, 6.25, 10],
      "vertex_ai/claude-opus-5": [5, 25, 0.5, 6.25, 10],
      "vertex_ai/claude-sonnet-4-6": [3, 15, 0.3, 3.75, 6],
      "vertex_ai/claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
      "vertex_ai/claude-sonnet-5-5": [2, 10, 0.1, 2.5, 4],
    },
  ),
  ...rows(
    {
      source: MODEL_GARDEN,
      note: `${VERTEX_GLOBAL}; the Global table has no 1-hour cache write row, so it is Anthropic's twice the input (the batch row's 5.00 is half of that)`,
    },
    { "vertex_ai/claude-opus-4-5": [5, 25, 0.5, 6.25, 10] },
  ),
  ...rows(
    {
      source: pageOf("https://herogpu.com/models/"),
      note: "ZeroGPU (now herogpu.com) model page and public models API; no cache write rate listed",
    },
    {
      "zerogpu/gpt-5.4-nano": [0.2, 1.25, 0.02],
      "zerogpu/gpt-6-luna": [0.1, 0.5, 0.01],
    },
  ),
  ...rows(
    {
      source: pageOf("https://herogpu.com/models/"),
      note: "ZeroGPU (now herogpu.com) model page; its cached input costs the input rate, no cache discount",
    },
    { "zerogpu/gpt-5.6-luna": [0.2, 1.2, 0.2] },
  ),
};

/** The lookups over a table of rows; the module's own are over ROUTE_ROWS. */
export function routePrices(table: Readonly<Record<string, RouteRow>>) {
  const parsed = routeRowsSchema.parse(table);
  const row = (model: string) =>
    Object.hasOwn(parsed, model) ? parsed[model] : undefined;
  return {
    /** The rates of the route's row, or undefined for a name no row has. */
    ratesFor(model: string): RouteRates | undefined {
      const found = row(model);
      if (found === undefined) return undefined;
      const { input, output, cacheRead, cacheWrite, cacheWriteLong } = found;
      return { input, output, cacheRead, cacheWrite, cacheWriteLong };
    },
    names(model: string): boolean {
      return row(model) !== undefined;
    },
  };
}

export const { ratesFor: routeRatesFor, names: routeNames } =
  routePrices(ROUTE_ROWS);
