/**
 * What a call is charged per million tokens on a provider route whose rates
 * change with the prompt's length, for a model by the name the route gives
 * it: a Bedrock region (`us.anthropic.claude-haiku-5-5`), an Azure data zone
 * (`azure/eu/gpt-5.4`), a reseller (`perplexity/xai/grok-4.7`). Each card
 * was read from the route's own price page (`source`) on the day it names
 * (`checked`), none from the LiteLLM snapshot. A route the pages did not
 * confirm, every tier and the length each starts at, is not here: the
 * snapshot prices it while it ships, and an operator sets its rates.
 *
 * A name is looked up as it is; the caller tries it once more without what
 * is before its first `/`, as for the other tables. A name the Claude or
 * OpenAI table names is priced there first, so it is not repeated here.
 *
 * A tier starts past its boundary (`gt`), or at it (`ge`) where the page
 * says a prompt of exactly that length pays the tier's rate. A part the page
 * gives no rate for is left out and charged from the input rate, as the
 * snapshot's empty parts are. `boundarySource`: where the page gives both
 * tiers' rates but not the length between them, the model maker's own page
 * that gives it, with the route's own page that says it uses the maker's
 * length where there is one. `until`: the last day a promotional price is listed for;
 * past it the card prices nothing, so a call is not charged the promotion.
 *
 * The cards are checked against `cardsSchema` when the module loads, so a
 * typo that would undercharge (a zero input or output rate, a tier cheaper
 * than the one before it, tiers out of order) fails the process instead of
 * the bill.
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
    boundarySource: z.union([https, z.array(https).min(1)]).optional(),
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
const cardsSchema = tieredCardsSchema;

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

const base = (...parts: Parts): TieredRates => ratesOf(parts);
const gt = (boundary: number, ...parts: Parts): Tier => ({
  ...ratesOf(parts),
  boundary,
  inclusive: false,
});
const ge = (boundary: number, ...parts: Parts): Tier => ({
  ...ratesOf(parts),
  boundary,
  inclusive: true,
});

const CHECKED = "2026-12-16";
/** The day the reseller, Azure Global and Foundry pages below were read. */
const CHECKED_ROUTES = "2026-12-18";

type Shared = Pick<TieredCard, "source"> &
  Partial<Pick<TieredCard, "boundarySource" | "checked" | "until" | "note">>;

/**
 * Cards read from the same pages, each a base and its tiers, shortest first.
 * `checked` is the day of the rates' page where it is not `CHECKED`.
 */
function cards(
  shared: Shared,
  byName: Readonly<Record<string, [TieredRates, ...Tier[]]>>,
): Record<string, TieredCard> {
  return Object.fromEntries(
    Object.entries(byName).map(([name, [rates, ...tiers]]) => [
      name,
      { checked: CHECKED, ...shared, base: rates, tiers },
    ]),
  );
}

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const AI_STUDIO = "https://aistudio.google.com/docs/pricing";
const AWS_PRICE_LIST =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/us-east-1/index.json";
const AWS_PRICE_LIST_MUMBAI =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/ap-south-1/index.json";
const AZURE_GPT5 =
  "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT5%27";
const AZURE_GPT6 =
  "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT6%27";
const AZURE_GROK =
  "https://prices.azure.com/api/retail/prices?$filter=contains(meterName,'Grok') or contains(productName,'Grok')";
/** The Foundry meters whose name holds `token`, an URL-encoded model name. */
const azureMeters = (token: string) =>
  `https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20contains(meterName,%27${token}%27)`;
const BEDROCK = "https://aws.amazon.com/bedrock/pricing/";
const BEDROCK_CARDS =
  "https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-";
const COPILOT =
  "https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing";
const DATABRICKS =
  "https://www.databricks.com/product/pricing/proprietary-foundation-model-serving";
const EMPIRIOLABS = "https://empiriolabs.ai/pricing";
const GROK_MODELS = "https://docs.grok.com/developers/models/";
const KYMA = "https://kymaapi.com/v1/models";
const META = "https://dev.meta.ai/products/meta-model-api";
const MINIMAX = "https://platform.minimax.io/docs/guides/pricing-paygo";
const MODEL_GARDEN =
  "https://cloud.google.com/model-garden/partner-models/pricing";
const OPENAI = "https://developers.openai.com/api/docs/pricing";
const OPENAI_MODELS = "https://developers.openai.com/api/docs/models/";
const OPENROUTER = "https://openrouter.ai/api/v1/models";
const OPENROUTER_PAGES = "https://openrouter.ai/";
const ORACLE =
  "https://apexapps.oracle.com/pls/apex/cetools/api/v1/products/?currencyCode=USD";
const PERPLEXITY_AGENT = "https://docs.perplexity.ai/docs/agent-api/models.md";
const PERPLEXITY_ORCHESTRATOR =
  "https://docs.perplexity.ai/docs/orchestrator/models.md";
const VERTEX = "https://cloud.google.com/vertex-ai/generative-ai/pricing";

/**
 * Azure's meters name a short and a long context without a length. OpenAI's
 * page says where Long starts for each model it prices in both tiers (above
 * 272,000 input tokens, cached input included), and Microsoft Learn says
 * Azure OpenAI uses OpenAI's threshold for every model. Both were read on
 * 2026-12-18; a row is here only where both say so.
 */
const AZURE_BOUNDARY = [
  "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure#short-context-and-long-context",
  OPENAI,
];
const OPENAI_BOUNDARY =
  "the 272,000-token boundary is OpenAI's, which Microsoft Learn says Azure OpenAI uses for each model, both read on 2026-12-18";
const AZURE_VERSION =
  "a dated name takes the base model's rates, as Azure meters do not split by model version";

/**
 * A name without its region prefix (`anthropic.…`, `openai.…`) is Bedrock's
 * In-Region route, which the page prices at 1.1x the Global one.
 */
export const TIERED_CARDS: Readonly<Record<string, TieredCard>> =
  cardsSchema.parse({
    ...cards(
      { source: [BEDROCK], boundarySource: ANTHROPIC },
      {
        "anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "au.anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "bedrock/us-gov-east-1/anthropic.claude-haiku-5-5": [
          base(0.12, 0.6, 0.012, 0.15, 0.24),
          gt(100_000, 0.6, 3, 0.06, 0.75, 1.2),
        ],
        "bedrock/us-gov-west-1/anthropic.claude-haiku-5-5": [
          base(0.12, 0.6, 0.012, 0.15, 0.24),
          gt(100_000, 0.6, 3, 0.06, 0.75, 1.2),
        ],
        "bedrock_mantle/anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "bedrock_mantle/us-gov-west-1/anthropic.claude-haiku-5-5": [
          base(0.12, 0.6, 0.012, 0.15, 0.24),
          gt(100_000, 0.6, 3, 0.06, 0.75, 1.2),
        ],
        "ca.anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "eu.anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "global.anthropic.claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          gt(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
        "jp.anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
        "us-gov.anthropic.claude-haiku-5-5": [
          base(0.12, 0.6, 0.012, 0.15, 0.24),
          gt(100_000, 0.6, 3, 0.06, 0.75, 1.2),
        ],
        "us.anthropic.claude-haiku-5-5": [
          base(0.11, 0.55, 0.011, 0.1375, 0.22),
          gt(100_000, 0.55, 2.75, 0.055, 0.6875, 1.1),
        ],
      },
    ),
    ...cards(
      { source: [AZURE_GPT5] },
      {
        "azure/eu/gpt-5.4": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
        "azure/eu/gpt-5.4-2026-03-05": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
        "azure/eu/gpt-5.4-pro": [base(33, 198), gt(272_000, 66, 297)],
        "azure/gpt-5.4": [base(2.5, 15, 0.25), gt(272_000, 5, 22.5, 0.5)],
        "azure/gpt-5.4-2026-03-05": [
          base(2.5, 15, 0.25),
          gt(272_000, 5, 22.5, 0.5),
        ],
        "azure/gpt-5.4-pro": [base(30, 180), gt(272_000, 60, 270)],
        "azure/gpt-5.4-pro-2026-03-05": [base(30, 180), gt(272_000, 60, 270)],
        "azure/us/gpt-5.4": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
        "azure/us/gpt-5.4-2026-03-05": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
        "azure/us/gpt-5.4-pro": [base(33, 198), gt(272_000, 66, 297)],
        "azure_ai/gpt-5.4": [base(2.5, 15, 0.25), gt(272_000, 5, 22.5, 0.5)],
        "azure_ai/gpt-5.4-2026-03-05": [
          base(2.5, 15, 0.25),
          gt(272_000, 5, 22.5, 0.5),
        ],
        "azure_ai/gpt-5.4-pro": [base(30, 180), gt(272_000, 60, 270)],
        "azure_ai/gpt-5.4-pro-2026-03-05": [
          base(30, 180),
          gt(272_000, 60, 270),
        ],
      },
    ),
    ...cards(
      { source: [ANTHROPIC] },
      {
        "azure_ai/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          gt(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
        "bedrock/claude_platform/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          gt(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
      },
    ),
    ...cards(
      { source: [AZURE_GROK], boundarySource: `${GROK_MODELS}grok-4.3` },
      {
        "azure_ai/grok-4.3": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
      },
    ),
    ...cards(
      { source: [AZURE_GROK], boundarySource: `${GROK_MODELS}grok-4.6` },
      {
        "azure_ai/grok-4.6": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      { source: [AZURE_GROK], boundarySource: `${GROK_MODELS}grok-4.7` },
      {
        "azure_ai/grok-4.7": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      {
        source: [AWS_PRICE_LIST, BEDROCK, `${BEDROCK_CARDS}openai-gpt-54.html`],
      },
      {
        "bedrock_mantle/openai.gpt-5.4": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
        "us.openai.gpt-5.4": [
          base(2.75, 16.5, 0.275),
          gt(272_000, 5.5, 24.75, 0.55),
        ],
      },
    ),
    ...cards(
      {
        source: [AWS_PRICE_LIST, BEDROCK, `${BEDROCK_CARDS}openai-gpt-55.html`],
      },
      {
        "bedrock_mantle/openai.gpt-5.5": [
          base(5.5, 33, 0.55),
          gt(272_000, 11, 49.5, 1.1),
        ],
        "us.openai.gpt-5.5": [base(5.5, 33, 0.55), gt(272_000, 11, 49.5, 1.1)],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-56-luna.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-5.6-luna": [
          base(0.22, 1.32, 0.022, 0.275),
          gt(272_000, 0.44, 1.98, 0.044, 0.55),
        ],
        "global.openai.gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "us.openai.gpt-5.6-luna": [
          base(0.22, 1.32, 0.022, 0.275),
          gt(272_000, 0.44, 1.98, 0.044, 0.55),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-56-sol.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-5.6-sol": [
          base(5.5, 33, 0.55, 6.875),
          gt(272_000, 11, 49.5, 1.1, 13.75),
        ],
        "global.openai.gpt-5.6-sol": [
          base(5, 30, 0.5, 6.25),
          gt(272_000, 10, 45, 1, 12.5),
        ],
        "us.openai.gpt-5.6-sol": [
          base(5.5, 33, 0.55, 6.875),
          gt(272_000, 11, 49.5, 1.1, 13.75),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-56-terra.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-5.6-terra": [
          base(2.2, 13.2, 0.22, 2.75),
          gt(272_000, 4.4, 19.8, 0.44, 5.5),
        ],
        "global.openai.gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
        "us.openai.gpt-5.6-terra": [
          base(2.2, 13.2, 0.22, 2.75),
          gt(272_000, 4.4, 19.8, 0.44, 5.5),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-6-astra.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-6-astra": [
          base(11, 55, 1.1, 13.75),
          gt(272_000, 22, 82.5, 2.2, 27.5),
        ],
        "global.openai.gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "us.openai.gpt-6-astra": [
          base(11, 55, 1.1, 13.75),
          gt(272_000, 22, 82.5, 2.2, 27.5),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-6-luna.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-6-luna": [
          base(0.11, 0.55, 0.011, 0.1375),
          gt(272_000, 0.22, 0.825, 0.022, 0.275),
        ],
        "global.openai.gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "openai.gpt-6-luna": [
          base(0.11, 0.55, 0.011, 0.1375),
          gt(272_000, 0.22, 0.825, 0.022, 0.275),
        ],
        "us.openai.gpt-6-luna": [
          base(0.11, 0.55, 0.011, 0.1375),
          gt(272_000, 0.22, 0.825, 0.022, 0.275),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-6-sol.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-6-sol": [
          base(2.2, 11, 0.22, 2.75),
          gt(272_000, 4.4, 16.5, 0.44, 5.5),
        ],
        "global.openai.gpt-6-sol": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
        "openai.gpt-6-sol": [
          base(2.2, 11, 0.22, 2.75),
          gt(272_000, 4.4, 16.5, 0.44, 5.5),
        ],
        "us.openai.gpt-6-sol": [
          base(2.2, 11, 0.22, 2.75),
          gt(272_000, 4.4, 16.5, 0.44, 5.5),
        ],
      },
    ),
    ...cards(
      { source: [AWS_PRICE_LIST, BEDROCK] },
      {
        "bedrock_mantle/openai.gpt-6.1-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
        "bedrock_mantle/openai.gpt-6.1-terra": [
          base(1.1, 5.5, 0.055, 1.375),
          gt(272_000, 2.2, 8.25, 0.11, 2.75),
        ],
        "bedrock_mantle/openai.gpt-6.2-astra": [
          base(8.8, 44, 0.44, 11),
          gt(272_000, 17.6, 66, 0.88, 22),
        ],
        "bedrock_mantle/openai.gpt-6.2-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
        "global.openai.gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "global.openai.gpt-6.1-terra": [
          base(1, 5, 0.05, 1.25),
          gt(272_000, 2, 7.5, 0.1, 2.5),
        ],
        "global.openai.gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
        "global.openai.gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "openai.gpt-6.2-astra": [
          base(8.8, 44, 0.44, 11),
          gt(272_000, 17.6, 66, 0.88, 22),
        ],
        "openai.gpt-6.2-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
        "us.openai.gpt-6.1-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
        "us.openai.gpt-6.1-terra": [
          base(1.1, 5.5, 0.055, 1.375),
          gt(272_000, 2.2, 8.25, 0.11, 2.75),
        ],
        "us.openai.gpt-6.2-astra": [
          base(8.8, 44, 0.44, 11),
          gt(272_000, 17.6, 66, 0.88, 22),
        ],
        "us.openai.gpt-6.2-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-daybreak-blue-56-sol.html`,
        ],
      },
      {
        "bedrock_mantle/openai.gpt-daybreak-blue-5.6-sol": [
          base(5.5, 33, 0.55, 6.875),
          gt(272_000, 11, 49.5, 1.1, 13.75),
        ],
        "global.openai.gpt-daybreak-blue-5.6-sol": [
          base(5, 30, 0.5, 6.25),
          gt(272_000, 10, 45, 1, 12.5),
        ],
        "us.openai.gpt-daybreak-blue-5.6-sol": [
          base(5.5, 33, 0.55, 6.875),
          gt(272_000, 11, 49.5, 1.1, 13.75),
        ],
      },
    ),
    ...cards(
      { source: [`${BEDROCK_CARDS}openai-gpt-56-luna.html`, BEDROCK] },
      {
        "bedrock_mantle/us-gov-east-1/openai.gpt-5.6-luna": [
          base(0.27, 1.62, 0.027, 0.3375),
          gt(272_000, 0.54, 2.43, 0.054, 0.675),
        ],
        "bedrock_mantle/us-gov-west-1/openai.gpt-5.6-luna": [
          base(0.27, 1.62, 0.027, 0.3375),
          gt(272_000, 0.54, 2.43, 0.054, 0.675),
        ],
        "us-gov.openai.gpt-5.6-luna": [
          base(0.27, 1.62, 0.027, 0.3375),
          gt(272_000, 0.54, 2.43, 0.054, 0.675),
        ],
      },
    ),
    ...cards(
      { source: [`${BEDROCK_CARDS}openai-gpt-56-terra.html`, BEDROCK] },
      {
        "bedrock_mantle/us-gov-east-1/openai.gpt-5.6-terra": [
          base(2.7, 16.2, 0.27, 3.375),
          gt(272_000, 5.4, 24.3, 0.54, 6.75),
        ],
        "bedrock_mantle/us-gov-west-1/openai.gpt-5.6-terra": [
          base(2.7, 16.2, 0.27, 3.375),
          gt(272_000, 5.4, 24.3, 0.54, 6.75),
        ],
        "us-gov.openai.gpt-5.6-terra": [
          base(2.7, 16.2, 0.27, 3.375),
          gt(272_000, 5.4, 24.3, 0.54, 6.75),
        ],
      },
    ),
    ...cards(
      {
        source: [DATABRICKS],
        boundarySource: ANTHROPIC,
        note: "list price at $0.07 per DBU; contract discounts excluded",
      },
      {
        "databricks/databricks-claude-haiku-5-5": [
          base(0.10003, 0.50001, 0.01001, 0.12502, 0.19999),
          gt(100_000, 0.50001, 2.49998, 0.04998, 0.62503, 1.00002),
        ],
      },
    ),
    ...cards(
      { source: [EMPIRIOLABS] },
      {
        "empiriolabs/fugu-ultra-v1-0": [
          base(5, 30, 0.5),
          gt(272_000, 10, 45, 1),
        ],
        "empiriolabs/fugu-ultra-v1-1": [
          base(5, 30, 0.5),
          gt(272_000, 10, 45, 1),
        ],
        "empiriolabs/fugu-ultra-v2-0": [
          base(5, 30, 0.5),
          gt(272_000, 10, 45, 1),
        ],
        "empiriolabs/glm-5-1": [
          base(0.99, 3.8, 0.2),
          gt(32_000, 1.25, 4.2, 0.25),
        ],
        "empiriolabs/minimax-m3": [
          base(0.225, 0.9, 0.045),
          gt(512_000, 0.45, 1.8, 0.09),
        ],
        "empiriolabs/minimax-m3:priority": [
          base(0.3375, 1.35, 0.0675),
          gt(512_000, 0.675, 2.7, 0.135),
        ],
        "empiriolabs/qwen3-5-122b-a10b": [
          base(0.17, 1.35),
          gt(128_000, 0.38, 3),
        ],
        "empiriolabs/qwen3-5-27b": [base(0.13, 1), gt(128_000, 0.29, 2.3)],
        "empiriolabs/qwen3-5-35b-a3b": [
          base(0.057, 0.459),
          gt(128_000, 0.229, 1.835),
        ],
        "empiriolabs/qwen3-5-397b-a17b": [
          base(0.25, 1.5),
          gt(128_000, 0.55, 3.3),
        ],
        "empiriolabs/qwen3-5-flash:variant1": [
          base(0.033, 0.32),
          gt(128_000, 0.13, 1.3),
          gt(256_000, 0.195, 1.95),
        ],
        "empiriolabs/qwen3-5-plus": [base(0.36, 2.21), gt(256_000, 0.45, 2.76)],
        "empiriolabs/qwen3-5-plus:variant1": [
          base(0.13, 0.78),
          gt(128_000, 0.32, 1.95),
          gt(256_000, 0.65, 3.9),
        ],
        "empiriolabs/qwen3-6-flash": [base(0.25, 1.5), gt(256_000, 1, 4)],
        "empiriolabs/qwen3-6-flash:variant1": [
          base(0.185, 1.1),
          gt(256_000, 0.74, 4),
        ],
        "empiriolabs/qwen3-6-plus": [base(0.5, 3), gt(256_000, 2, 7.2)],
        "empiriolabs/qwen3-6-plus:variant1": [
          base(0.31, 1.85),
          gt(256_000, 1.25, 6.8),
        ],
        "empiriolabs/qwen3-7-flash": [
          base(0.03, 0.13, 0.006),
          gt(32_000, 0.1, 0.4, 0.02),
          gt(256_000, 0.2, 0.8, 0.04),
        ],
        "empiriolabs/qwen3-7-flash:variant1": [
          base(0.029, 0.12, 0.006),
          gt(32_000, 0.092, 0.36, 0.019),
          gt(256_000, 0.18, 0.72, 0.036),
        ],
        "empiriolabs/qwen3-7-plus": [
          base(0.4, 1.6, 0.09),
          gt(256_000, 1.2, 4.8, 0.27),
        ],
        "empiriolabs/qwen3-7-plus:variant1": [
          base(0.31, 1.25, 0.065),
          gt(256_000, 0.95, 3.75, 0.19),
        ],
        "empiriolabs/seed-2-0-code": [
          base(0.55, 3.3, 0.11),
          gt(128_000, 1.1, 6.6, 0.22),
        ],
        "empiriolabs/seed-2-0-lite": [
          base(0.27, 2.15, 0.054),
          gt(128_000, 0.54, 4.3, 0.108),
        ],
        "empiriolabs/seed-2-0-mini": [
          base(0.11, 0.44, 0.022),
          gt(128_000, 0.22, 0.88, 0.044),
        ],
        "empiriolabs/seed-2-0-pro": [
          base(0.55, 3.3, 0.11),
          gt(128_000, 1.1, 6.6, 0.22),
        ],
      },
    ),
    ...cards(
      { source: [AI_STUDIO] },
      {
        "gemini-3.1-pro-preview": [base(2, 12, 0.2), gt(200_000, 4, 18, 0.4)],
        "gemini-3.1-pro-preview-customtools": [
          base(2, 12, 0.2),
          gt(200_000, 4, 18, 0.4),
        ],
        "gemini/gemini-3.1-pro-preview": [
          base(2, 12, 0.2),
          gt(200_000, 4, 18, 0.4),
        ],
        "gemini/gemini-3.1-pro-preview-customtools": [
          base(2, 12, 0.2),
          gt(200_000, 4, 18, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [COPILOT] },
      {
        "github_copilot/claude-haiku-5.5": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(100_000, 0.5, 2.5, 0.05, 0.625),
        ],
        "github_copilot/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(200_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "github_copilot/gpt-5.6-sol": [
          base(4, 20, 0.4, 5),
          gt(272_000, 8, 30, 0.8, 10),
        ],
        "github_copilot/gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "github_copilot/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "github_copilot/gpt-6-sol": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
        "github_copilot/gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "github_copilot/gpt-6.1-terra": [
          base(1, 5, 0.05, 1.25),
          gt(272_000, 2, 7.5, 0.1, 2.5),
        ],
        "github_copilot/gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
        "github_copilot/gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "github_copilot/grok-4.5": [base(2, 6, 0.5), gt(200_000, 4, 12, 1)],
        "github_copilot/grok-4.6": [base(2, 6, 0.5), gt(200_000, 4, 12, 1)],
        "github_copilot/grok-4.7": [base(2, 6, 0.5), gt(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      { source: [OPENAI, `${OPENAI_MODELS}gpt-5.6-sol`] },
      {
        "gpt-5.6": [
          base(5, 30, 0.5, 6.25, 12.5),
          gt(272_000, 10, 45, 1, 12.5, 25),
        ],
      },
    ),
    ...cards(
      { source: [OPENAI], until: "2026-12-31" },
      {
        "gpt-6-astra-healthcare": [base(10, 50, 1), gt(272_000, 20, 75, 2)],
        "gpt-6-astra-law": [base(10, 50, 1), gt(272_000, 20, 75, 2)],
        "gpt-6-rosalind": [
          base(10, 50, 1, 12.5, 25),
          gt(272_000, 20, 75, 2, 25, 50),
        ],
        "gpt-6.1-sol-healthcare": [base(2, 10, 0.1), gt(272_000, 4, 15, 0.2)],
        "gpt-6.2-astra-healthcare": [
          base(8, 40, 0.4, 10, 20),
          gt(272_000, 16, 60, 0.8, 20, 40),
        ],
        "gpt-6.2-astra-law": [
          base(8, 40, 0.4, 10, 20),
          gt(272_000, 16, 60, 0.8, 20, 40),
        ],
        "gpt-6.2-sol-healthcare": [
          base(2, 10, 0.1, 2.5, 5),
          gt(272_000, 4, 15, 0.2, 5, 10),
        ],
      },
    ),
    ...cards(
      { source: [OPENAI] },
      {
        "gpt-6-cyber": [
          base(20, 100, 2, 25, 50),
          gt(272_000, 40, 150, 4, 50, 100),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST_MUMBAI,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-56-luna.html`,
        ],
      },
      {
        "in.openai.gpt-5.6-luna": [
          base(0.22, 1.32, 0.022, 0.275),
          gt(272_000, 0.44, 1.98, 0.044, 0.55),
        ],
      },
    ),
    ...cards(
      {
        source: [
          AWS_PRICE_LIST_MUMBAI,
          BEDROCK,
          `${BEDROCK_CARDS}openai-gpt-56-terra.html`,
        ],
      },
      {
        "in.openai.gpt-5.6-terra": [
          base(2.2, 13.2, 0.22, 2.75),
          gt(272_000, 4.4, 19.8, 0.44, 5.5),
        ],
      },
    ),
    ...cards(
      { source: [KYMA] },
      {
        "kyma/gpt-6-luna": [
          base(0.1639, 0.8195, 0.0135),
          gt(272_000, 0.3278, 1.22925),
        ],
        "kyma/gpt-6.1-sol": [base(2.7, 13.5, 0.135), gt(272_000, 5.4, 20.25)],
      },
    ),
    ...cards(
      { source: [META] },
      {
        "meta/muse-ember-1.0": [
          base(0.1, 0.5, 0.004),
          gt(200_000, 0.3, 1.5, 0.012),
        ],
      },
    ),
    ...cards(
      {
        source: [MINIMAX],
        note: "the page's permanent 50% off its list price",
      },
      {
        "minimax/MiniMax-M3": [
          base(0.3, 1.2, 0.06),
          gt(512_000, 0.6, 2.4, 0.12),
        ],
      },
    ),
    ...cards(
      { source: [ORACLE] },
      {
        "oci/xai.grok-4.20-0309-non-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "oci/xai.grok-4.20-0309-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "oci/xai.grok-4.20-non-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "oci/xai.grok-4.20-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [OPENROUTER, `${OPENROUTER_PAGES}openai/gpt-6.2-astra`] },
      {
        "openrouter/openai/gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
      },
    ),
    ...cards(
      { source: [OPENROUTER, `${OPENROUTER_PAGES}openai/gpt-6.2-sol`] },
      {
        "openrouter/openai/gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
      },
    ),
    ...cards(
      { source: [PERPLEXITY_AGENT] },
      {
        "perplexity/anthropic/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(100_000, 0.5, 2.5, 0.05, 0.625),
        ],
        "perplexity/openai/gpt-5.5": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)],
        "perplexity/openai/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "perplexity/openai/gpt-5.6-sol": [
          base(5, 30, 0.5, 6.25),
          gt(272_000, 10, 45, 1, 12.5),
        ],
        "perplexity/openai/gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
        "perplexity/openai/gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "perplexity/openai/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "perplexity/openai/gpt-6-sol": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
        "perplexity/openai/gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "perplexity/openai/gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
        "perplexity/openai/gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "perplexity/xai/grok-4.5": [base(2, 6, 0.3), ge(200_000, 4, 12, 0.6)],
        "perplexity/xai/grok-4.6": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
        "perplexity/xai/grok-4.7": [
          base(2, 6, 0.5, 2),
          ge(200_000, 4, 12, 1, 4),
        ],
      },
    ),
    ...cards(
      { source: [PERPLEXITY_ORCHESTRATOR] },
      {
        "perplexity_orchestrator/anthropic/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          gt(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
        "perplexity_orchestrator/openai/gpt-5.4": [
          base(2.5, 15, 0.25),
          gt(272_000, 5, 22.5, 0.5),
        ],
        "perplexity_orchestrator/openai/gpt-5.5": [
          base(5, 30, 0.5),
          gt(272_000, 10, 45, 1),
        ],
        "perplexity_orchestrator/openai/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "perplexity_orchestrator/openai/gpt-5.6-sol": [
          base(5, 30, 0.5, 6.25),
          gt(272_000, 10, 45, 1, 12.5),
        ],
        "perplexity_orchestrator/openai/gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
        "perplexity_orchestrator/openai/gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "perplexity_orchestrator/openai/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "perplexity_orchestrator/openai/gpt-6-sol": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
        "perplexity_orchestrator/openai/gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "perplexity_orchestrator/openai/gpt-6.1-terra": [
          base(1, 5, 0.05, 1.25),
          gt(272_000, 2, 7.5, 0.1, 2.5),
        ],
        "perplexity_orchestrator/openai/gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
        "perplexity_orchestrator/openai/gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "perplexity_orchestrator/xai/grok-4.5": [
          base(2, 6, 0.3),
          ge(200_000, 4, 12, 0.6),
        ],
        "perplexity_orchestrator/xai/grok-4.6": [
          base(2, 6, 0.5),
          ge(200_000, 4, 12, 1),
        ],
        "perplexity_orchestrator/xai/grok-4.7": [
          base(2, 6, 0.5),
          ge(200_000, 4, 12, 1),
        ],
      },
    ),
    ...cards(
      { source: [MODEL_GARDEN] },
      {
        "vertex_ai/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          ge(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
        "vertex_ai/claude-haiku-5-5@default": [
          base(0.1, 0.5, 0.01, 0.125, 0.2),
          ge(100_000, 0.5, 2.5, 0.05, 0.625, 1),
        ],
        "vertex_ai/claude-sonnet-4-5": [
          base(3.3, 16.5, 0.33, 4.13, 6.6),
          ge(200_000, 6.6, 24.75, 0.66, 8.25, 13.2),
        ],
        "vertex_ai/claude-sonnet-4-5@20250929": [
          base(3.3, 16.5, 0.33, 4.13, 6.6),
          ge(200_000, 6.6, 24.75, 0.66, 8.25, 13.2),
        ],
        "vertex_ai/meta/muse-ember-1.0": [
          base(0.1, 0.5, 0.004),
          gt(200_000, 0.3, 1.5, 0.012),
        ],
        "vertex_ai/xai/grok-4.20-non-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "vertex_ai/xai/grok-4.20-reasoning": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "vertex_ai/xai/grok-4.3": [
          base(1.25, 2.5, 0.2),
          gt(200_000, 2.5, 5, 0.4),
        ],
        "vertex_ai/xai/grok-4.6": [base(2, 6, 0.5), gt(200_000, 4, 12, 1)],
        "vertex_ai/xai/grok-4.7": [base(2, 6, 0.5), gt(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      { source: [VERTEX] },
      {
        "vertex_ai/gemini-3.1-pro-preview": [
          base(2, 12, 0.2),
          gt(200_000, 4, 18, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.20-0309-reasoning`] },
      {
        "xai/grok-4.20": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
        "xai/grok-4.20-0309": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
        "xai/grok-4.20-0309-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
        "xai/grok-4.20-beta-0309": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-0309-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-latest-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-0304": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-0304-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-reasoning-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-reasoning-gv2": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-reasoning-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.20-0309-non-reasoning`] },
      {
        "xai/grok-4.20-0309-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-0309-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-latest-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-beta-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-0304-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-experimental-beta-non-reasoning-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-non-reasoning": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-non-reasoning-gv2": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-non-reasoning-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.20-multi-agent-0309`] },
      {
        "xai/grok-4.20-multi-agent": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-0309": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-beta-0309": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-beta-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-experimental-beta-0304": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-experimental-beta-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
        "xai/grok-4.20-multi-agent-latest": [
          base(1.25, 2.5, 0.2),
          ge(200_000, 2.5, 5, 0.4),
        ],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.3`] },
      {
        "xai/grok-4.3": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
        "xai/grok-4.3-latest": [base(1.25, 2.5, 0.2), ge(200_000, 2.5, 5, 0.4)],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.5`] },
      {
        "xai/grok-4.5": [base(2, 6, 0.3), ge(200_000, 4, 12, 0.6)],
        "xai/grok-4.5-latest": [base(2, 6, 0.3), ge(200_000, 4, 12, 0.6)],
        "xai/grok-build-latest": [base(2, 6, 0.3), ge(200_000, 4, 12, 0.6)],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.6`] },
      {
        "xai/grok-4.6": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
        "xai/grok-4.6-latest": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      { source: [`${GROK_MODELS}grok-4.7`] },
      {
        "xai/grok-4.7": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
        "xai/grok-4.7-latest": [base(2, 6, 0.5), ge(200_000, 4, 12, 1)],
      },
    ),
    ...cards(
      {
        source: ["https://aihubmix.com/model/gpt-5.5"],
        checked: CHECKED_ROUTES,
        note: "AIHubMix reseller price, the same on its model page and public models API",
      },
      { "aihubmix/gpt-5.5": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)] },
    ),
    ...cards(
      {
        source: ["https://aihubmix.com/model/gpt-5.5-pro"],
        checked: CHECKED_ROUTES,
        note: "AIHubMix reseller price; the API lists no cache rate for the model",
      },
      { "aihubmix/gpt-5.5-pro": [base(30, 180), gt(272_000, 60, 270)] },
    ),
    ...cards(
      {
        source: ["https://aihubmix.com/model/gpt-5.6-luna"],
        checked: CHECKED_ROUTES,
        note: "AIHubMix reseller price, the same on its model page and public models API",
      },
      {
        "aihubmix/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
      },
    ),
    ...cards(
      {
        source: ["https://aihubmix.com/model/gpt-5.6-terra"],
        checked: CHECKED_ROUTES,
        note: "AIHubMix reseller price, the same on its model page and public models API",
      },
      {
        "aihubmix/gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
      },
    ),
    ...cards(
      {
        source: ["https://opencode.ai/console/go"],
        checked: CHECKED_ROUTES,
        note: "OpenCode Go subscription: this per-token rate draws down the monthly allowance and bills past it",
      },
      {
        "opencode_go/claude-haiku-5-5": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(100_000, 0.5, 2.5, 0.05, 0.625),
        ],
        "opencode_go/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "opencode_go/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT5],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure/gpt-5.5": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)],
        "azure/gpt-5.5-2026-04-24": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)],
        "azure/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "azure/gpt-5.6-luna-2026-07-09": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "azure/gpt-5.6-sol": [base(4, 20, 0.4, 5), gt(272_000, 8, 30, 0.8, 10)],
        "azure/gpt-5.6-sol-2026-07-09": [
          base(4, 20, 0.4, 5),
          gt(272_000, 8, 30, 0.8, 10),
        ],
        "azure/gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
        "azure/gpt-5.6-terra-2026-07-09": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT6],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure/gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "azure/gpt-6-astra-2026-09-03": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
        "azure/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "azure/gpt-6-luna-2026-09-22": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
        "azure/gpt-6-sol": [base(2, 10, 0.2, 2.5), gt(272_000, 4, 15, 0.4, 5)],
        "azure/gpt-6-sol-2026-09-22": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
        "azure/gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "azure/gpt-6.1-sol-2026-09-29": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
        "azure/gpt-6.1-terra": [
          base(1, 5, 0.05, 1.25),
          gt(272_000, 2, 7.5, 0.1, 2.5),
        ],
        "azure/gpt-6.2-astra": [
          base(8, 40, 0.4, 10),
          gt(272_000, 16, 60, 0.8, 20),
        ],
        "azure/gpt-6.2-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("5.5")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure_ai/gpt-5.5": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)],
        "azure_ai/gpt-5.5-2026-04-24": [
          base(5, 30, 0.5),
          gt(272_000, 10, 45, 1),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("5.6%20luna")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure_ai/gpt-5.6-luna": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
        "azure_ai/gpt-5.6-luna-2026-07-09": [
          base(0.2, 1.2, 0.02, 0.25),
          gt(272_000, 0.4, 1.8, 0.04, 0.5),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("5.6%20sol")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure_ai/gpt-5.6-sol": [
          base(4, 20, 0.4, 5),
          gt(272_000, 8, 30, 0.8, 10),
        ],
        "azure_ai/gpt-5.6-sol-2026-07-09": [
          base(4, 20, 0.4, 5),
          gt(272_000, 8, 30, 0.8, 10),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("5.6%20terra")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure_ai/gpt-5.6-terra": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
        "azure_ai/gpt-5.6-terra-2026-07-09": [
          base(2, 12, 0.2, 2.5),
          gt(272_000, 4, 18, 0.4, 5),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("6-astra")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure_ai/gpt-6-astra": [
          base(10, 50, 1, 12.5),
          gt(272_000, 20, 75, 2, 25),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("6-luna")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure_ai/gpt-6-luna": [
          base(0.1, 0.5, 0.01, 0.125),
          gt(272_000, 0.2, 0.75, 0.02, 0.25),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("6-sol")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure_ai/gpt-6-sol": [
          base(2, 10, 0.2, 2.5),
          gt(272_000, 4, 15, 0.4, 5),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("6.1-sol")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure_ai/gpt-6.1-sol": [
          base(2, 10, 0.1, 2.5),
          gt(272_000, 4, 15, 0.2, 5),
        ],
      },
    ),
    ...cards(
      {
        source: [azureMeters("61%20terra")],
        boundarySource: AZURE_BOUNDARY,
        checked: CHECKED_ROUTES,
        note: `Azure Global Standard deployment; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure_ai/gpt-6.1-terra": [
          base(1, 5, 0.05, 1.25),
          gt(272_000, 2, 7.5, 0.1, 2.5),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT5],
        boundarySource: AZURE_BOUNDARY,
        note: `Azure Data Zone EU meters; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure/eu/gpt-5.5": [base(5.5, 33, 0.55), gt(272_000, 11, 49.5, 1.1)],
        "azure/eu/gpt-5.5-2026-04-24": [
          base(5.5, 33, 0.55),
          gt(272_000, 11, 49.5, 1.1),
        ],
        "azure/eu/gpt-5.6-luna": [
          base(0.22, 1.32, 0.022, 0.275),
          gt(272_000, 0.44, 1.98, 0.044, 0.55),
        ],
        "azure/eu/gpt-5.6-sol": [
          base(4.4, 22, 0.44, 5.5),
          gt(272_000, 8.8, 33, 0.88, 11),
        ],
        "azure/eu/gpt-5.6-terra": [
          base(2.2, 13.2, 0.22, 2.75),
          gt(272_000, 4.4, 19.8, 0.44, 5.5),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT6],
        boundarySource: AZURE_BOUNDARY,
        note: `Azure Data Zone EU meters; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure/eu/gpt-6-astra": [
          base(12, 60, 1.2, 15),
          gt(272_000, 24, 90, 2.4, 30),
        ],
        "azure/eu/gpt-6-luna": [
          base(0.12, 0.6, 0.012, 0.15),
          gt(272_000, 0.24, 0.9, 0.024, 0.3),
        ],
        "azure/eu/gpt-6-sol": [
          base(2.4, 12, 0.24, 3),
          gt(272_000, 4.8, 18, 0.48, 6),
        ],
        "azure/eu/gpt-6.1-sol": [
          base(2.4, 12, 0.12, 3),
          gt(272_000, 4.8, 18, 0.24, 6),
        ],
        "azure/eu/gpt-6.1-terra": [
          base(1.2, 6, 0.06, 1.5),
          gt(272_000, 2.4, 9, 0.12, 3),
        ],
        "azure/eu/gpt-6.2-astra": [
          base(9.6, 48, 0.48, 12),
          gt(272_000, 19.2, 72, 0.96, 24),
        ],
        "azure/eu/gpt-6.2-sol": [
          base(2.4, 12, 0.12, 3),
          gt(272_000, 4.8, 18, 0.24, 6),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT5],
        boundarySource: AZURE_BOUNDARY,
        note: `Azure Data Zone US meters; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
      },
      {
        "azure/us/gpt-5.5": [base(5.5, 33, 0.55), gt(272_000, 11, 49.5, 1.1)],
        "azure/us/gpt-5.5-2026-04-24": [
          base(5.5, 33, 0.55),
          gt(272_000, 11, 49.5, 1.1),
        ],
        "azure/us/gpt-5.6-luna": [
          base(0.22, 1.32, 0.022, 0.275),
          gt(272_000, 0.44, 1.98, 0.044, 0.55),
        ],
        "azure/us/gpt-5.6-sol": [
          base(4.4, 22, 0.44, 5.5),
          gt(272_000, 8.8, 33, 0.88, 11),
        ],
        "azure/us/gpt-5.6-terra": [
          base(2.2, 13.2, 0.22, 2.75),
          gt(272_000, 4.4, 19.8, 0.44, 5.5),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT6],
        boundarySource: AZURE_BOUNDARY,
        note: `Azure Data Zone US meters; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure/us/gpt-6-astra": [
          base(11, 55, 1.1, 13.75),
          gt(272_000, 22, 82.5, 2.2, 27.5),
        ],
        "azure/us/gpt-6-luna": [
          base(0.11, 0.55, 0.011, 0.1375),
          gt(272_000, 0.22, 0.825, 0.022, 0.275),
        ],
        "azure/us/gpt-6-sol": [
          base(2.2, 11, 0.22, 2.75),
          gt(272_000, 4.4, 16.5, 0.44, 5.5),
        ],
        "azure/us/gpt-6.1-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
        "azure/us/gpt-6.1-terra": [
          base(1.1, 5.5, 0.055, 1.375),
          gt(272_000, 2.2, 8.25, 0.11, 2.75),
        ],
        "azure/us/gpt-6.2-astra": [
          base(8.8, 44, 0.44, 11),
          gt(272_000, 17.6, 66, 0.88, 22),
        ],
        "azure/us/gpt-6.2-sol": [
          base(2.2, 11, 0.11, 2.75),
          gt(272_000, 4.4, 16.5, 0.22, 5.5),
        ],
      },
    ),
    ...cards(
      {
        source: [AZURE_GPT6],
        boundarySource: AZURE_BOUNDARY,
        note: `Azure Data Zone APAC meters; ${OPENAI_BOUNDARY}`,
      },
      {
        "azure/apac/gpt-6.1-sol": [
          base(2.4, 12, 0.12, 3),
          gt(272_000, 4.8, 18, 0.24, 6),
        ],
        "azure/apac/gpt-6.2-astra": [
          base(9.6, 48, 0.48, 12),
          gt(272_000, 19.2, 72, 0.96, 24),
        ],
        "azure/apac/gpt-6.2-sol": [
          base(2.4, 12, 0.12, 3),
          gt(272_000, 4.8, 18, 0.24, 6),
        ],
      },
    ),
  });

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The lookups over a table of cards; the module's own are over TIERED_CARDS. */
export function tieredPrices(table: Readonly<Record<string, TieredCard>>) {
  const parsed = cardsSchema.parse(table);
  const live = (model: string, today: string) => {
    const card = Object.hasOwn(parsed, model) ? parsed[model] : undefined;
    return card?.until !== undefined && today > card.until ? undefined : card;
  };
  return {
    /**
     * The rates of the longest tier a prompt of `promptTokens` reaches, or
     * undefined for a name no live card has. `today` is a UTC date.
     */
    ratesFor(
      model: string,
      promptTokens: number,
      today: string = utcToday(),
    ): TieredRates | undefined {
      const card = live(model, today);
      if (card === undefined) return undefined;
      const reached = card.tiers.filter((tier) =>
        tier.inclusive
          ? promptTokens >= tier.boundary
          : promptTokens > tier.boundary,
      );
      const tier = reached.at(-1);
      if (tier === undefined) return card.base;
      const { boundary: _boundary, inclusive: _inclusive, ...rates } = tier;
      return rates;
    },
    /** Whether a live card names `model`, whatever the prompt's length. */
    names(model: string, today: string = utcToday()): boolean {
      return live(model, today) !== undefined;
    },
  };
}

export const { ratesFor: tieredRatesFor, names: tieredNames } =
  tieredPrices(TIERED_CARDS);
