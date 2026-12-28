/**
 * The cards of the tiered price table read on 2026-12-18 for the names of
 * AIHubMix, OpenCode Go and Azure, and Azure's data-zone cards, whose rates
 * were read on 2026-12-16 and whose boundary on 2026-12-18.
 */

import {
  AZURE_GPT5,
  base,
  cards,
  gt,
  OPENAI,
} from "./model-prices-tiered-shape.ts";

/** The day the reseller, Azure Global and Foundry pages below were read. */
const CHECKED_ROUTES = "2026-12-18";

const AZURE_GPT6 =
  "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT6%27";
/** The Foundry meters whose name holds `token`, an URL-encoded model name. */
const azureMeters = (token: string) =>
  `https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20contains(meterName,%27${token}%27)`;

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

export const TIERED_ROUTE_CARDS = {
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
      "azure/gpt-6-astra": [base(10, 50, 1, 12.5), gt(272_000, 20, 75, 2, 25)],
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
      "azure/gpt-6.1-sol": [base(2, 10, 0.1, 2.5), gt(272_000, 4, 15, 0.2, 5)],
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
      "azure/gpt-6.2-sol": [base(2, 10, 0.1, 2.5), gt(272_000, 4, 15, 0.2, 5)],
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
      "azure_ai/gpt-5.5-2026-04-24": [base(5, 30, 0.5), gt(272_000, 10, 45, 1)],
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
      "azure_ai/gpt-6-sol": [base(2, 10, 0.2, 2.5), gt(272_000, 4, 15, 0.4, 5)],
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
    },
  ),
  ...cards(
    {
      source: [AZURE_GPT5],
      boundarySource: AZURE_BOUNDARY,
      checked: "2026-12-28",
      note: `Azure Data Zone EU meters; ${OPENAI_BOUNDARY}; ${AZURE_VERSION}`,
    },
    {
      "azure/eu/gpt-5.6-luna": [
        base(0.22, 1.32, 0.022, 0.275, 0.6),
        gt(272_000, 0.44, 1.98, 0.044, 0.55, 1.2),
      ],
      "azure/eu/gpt-5.6-sol": [
        base(4.4, 22, 0.44, 5.5, 12),
        gt(272_000, 8.8, 33, 0.88, 11, 24),
      ],
      "azure/eu/gpt-5.6-terra": [
        base(2.2, 13.2, 0.22, 2.75, 6),
        gt(272_000, 4.4, 19.8, 0.44, 5.5, 12),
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
};
