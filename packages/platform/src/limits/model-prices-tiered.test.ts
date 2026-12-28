import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  modelBillingRefusal,
  type ProviderUsage,
  priceProviderUsage,
} from "./model-prices.ts";
import { CLAUDE_CARDS } from "./model-prices-claude.ts";
import { openAiRatesFor } from "./model-prices-openai.ts";
import {
  TIERED_CARDS,
  type TieredCard,
  type TieredRates,
  tieredPrices,
} from "./model-prices-tiered.ts";

const CHECKED = "2026-12-16";
const PAGE = "https://example.com/pricing";

/** Made-up routes, so the shape is tested apart from any page's numbers. */
const FIXTURE: Record<string, TieredCard> = {
  "acme/past-1": {
    source: [PAGE],
    checked: CHECKED,
    base: { input: 1, output: 2 },
    tiers: [{ boundary: 1000, inclusive: false, input: 2, output: 4 }],
  },
  "acme/at-1": {
    source: [PAGE],
    checked: CHECKED,
    base: { input: 1, output: 2 },
    tiers: [{ boundary: 1000, inclusive: true, input: 2, output: 4 }],
  },
  "acme/three-1": {
    source: [PAGE],
    checked: CHECKED,
    base: { input: 1, output: 2, cacheRead: 0.1 },
    tiers: [
      { boundary: 100, inclusive: false, input: 3, output: 6, cacheRead: 0.3 },
      { boundary: 200, inclusive: false, input: 5, output: 9, cacheRead: 0.5 },
    ],
  },
  "acme/promo-1": {
    source: [PAGE],
    checked: CHECKED,
    until: "2026-12-31",
    base: { input: 1, output: 2 },
    tiers: [{ boundary: 1000, inclusive: false, input: 2, output: 4 }],
  },
};

describe("the tiered table's lookup", () => {
  const { ratesFor, names } = tieredPrices(FIXTURE);
  const today = "2026-12-16";

  test("a tier past its boundary starts one token past it", () => {
    expect(ratesFor("acme/past-1", 999, today)).toEqual({
      input: 1,
      output: 2,
    });
    expect(ratesFor("acme/past-1", 1000, today)).toEqual({
      input: 1,
      output: 2,
    });
    expect(ratesFor("acme/past-1", 1001, today)).toEqual({
      input: 2,
      output: 4,
    });
  });

  test("a tier at its boundary starts at the boundary itself", () => {
    expect(ratesFor("acme/at-1", 999, today)).toEqual({ input: 1, output: 2 });
    expect(ratesFor("acme/at-1", 1000, today)).toEqual({
      input: 2,
      output: 4,
    });
    expect(ratesFor("acme/at-1", 1001, today)).toEqual({
      input: 2,
      output: 4,
    });
  });

  test("a prompt pays the longest tier it reaches", () => {
    expect(ratesFor("acme/three-1", 100, today)).toEqual({
      input: 1,
      output: 2,
      cacheRead: 0.1,
    });
    expect(ratesFor("acme/three-1", 101, today)).toEqual({
      input: 3,
      output: 6,
      cacheRead: 0.3,
    });
    expect(ratesFor("acme/three-1", 201, today)).toEqual({
      input: 5,
      output: 9,
      cacheRead: 0.5,
    });
  });

  test("a promotional card prices through its last day and nothing after", () => {
    expect(ratesFor("acme/promo-1", 0, "2026-12-31")).toEqual({
      input: 1,
      output: 2,
    });
    expect(names("acme/promo-1", "2026-12-31")).toBe(true);
    expect(ratesFor("acme/promo-1", 0, "2027-01-01")).toBeUndefined();
    expect(names("acme/promo-1", "2027-01-01")).toBe(false);
  });

  test("a name is looked up as it is: the caller strips a gateway prefix", () => {
    expect(ratesFor("gateway/acme/past-1", 0, today)).toBeUndefined();
    expect(names("gateway/acme/past-1", today)).toBe(false);
    expect(names("acme/past-1", today)).toBe(true);
  });

  test("a card that would undercharge fails the load", () => {
    const one = FIXTURE["acme/past-1"] as TieredCard;
    const refused: TieredCard[] = [
      // A tier cheaper than the base.
      {
        ...one,
        tiers: [{ boundary: 1000, inclusive: false, input: 0.5, output: 4 }],
      },
      // Tiers out of order.
      {
        ...one,
        tiers: [
          { boundary: 2000, inclusive: false, input: 2, output: 4 },
          { boundary: 1000, inclusive: false, input: 3, output: 5 },
        ],
      },
      // No input rate.
      { ...one, base: { input: 0, output: 2 } },
      // A source that is not https.
      { ...one, source: ["http://example.com/pricing"] },
      // No tier at all.
      { ...one, tiers: [] },
      // A boundary source that cites nothing, or not over https.
      { ...one, boundarySource: [] },
      { ...one, boundarySource: ["http://example.com/pricing"] },
    ];
    for (const card of refused) {
      expect(() => tieredPrices({ "acme/bad-1": card })).toThrow();
    }
  });
});

const nothing: ProviderUsage = {
  model: "",
  inputTokens: 0,
  outputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "global",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: false,
};

describe("a call on a route the tiered table names", () => {
  test("xai/grok-4.7 pays its long rates from exactly 200K prompt tokens, as xAI's page says", () => {
    const at = (inputTokens: number) =>
      priceProviderUsage({
        ...nothing,
        model: "xai/grok-4.7",
        inputTokens,
        outputTokens: 1_000_000,
      });
    // $2 in, $6 out below 200K; $4 in, $12 out from it.
    expect(at(199_999).pricedBy).toBe("table");
    expect(at(199_999).costUsd).toBeCloseTo(0.399998 + 6, 9);
    expect(at(200_000).costUsd).toBeCloseTo(0.8 + 12, 9);
    expect(at(200_001).costUsd).toBeCloseTo(0.800004 + 12, 9);
  });

  test("us.anthropic.claude-haiku-5-5 pays its long rates one token past 100K, cache writes at the page's rate", () => {
    const at = (inputTokens: number, cacheCreationInputTokens = 0) =>
      priceProviderUsage({
        ...nothing,
        model: "us.anthropic.claude-haiku-5-5",
        inputTokens,
        cacheCreationInputTokens,
        outputTokens: 1_000_000,
      });
    // $0.11 in, $0.1375 a write, $0.55 out to 100K; $0.55, $0.6875, $2.75 past it.
    expect(at(50_000, 50_000).costUsd).toBeCloseTo(0.0055 + 0.006875 + 0.55, 9);
    expect(at(100_001).costUsd).toBeCloseTo(0.05500055 + 2.75, 9);
    expect(at(100_001).pricedBy).toBe("table");
  });

  test("a part the page gives no rate for is charged from the input rate", () => {
    // azure/gpt-5.4-pro: $30 in, $180 out, no cached input or write rate.
    expect(
      priceProviderUsage({
        ...nothing,
        model: "azure/gpt-5.4-pro",
        cacheReadInputTokens: 100_000,
        cacheCreationInputTokens: 100_000,
      }),
    ).toEqual({ costUsd: 3 + 3.75, pricedBy: "table" });
  });

  test("azure/gpt-5.6-sol pays its long rates one token past 272K, cache writes at Azure's rate", () => {
    const at = (inputTokens: number, cacheCreationInputTokens = 0) =>
      priceProviderUsage({
        ...nothing,
        model: "azure/gpt-5.6-sol",
        inputTokens,
        cacheCreationInputTokens,
        outputTokens: 1_000_000,
      });
    // $4 in, $5 a write, $20 out to 272K; $8, $10, $30 past it.
    expect(at(100_000, 100_000).costUsd).toBeCloseTo(0.4 + 0.5 + 20, 9);
    expect(at(272_000).pricedBy).toBe("table");
    expect(at(272_000).costUsd).toBeCloseTo(1.088 + 20, 9);
    expect(at(272_001).costUsd).toBeCloseTo(2.176008 + 30, 9);
  });

  test("a gateway's prefix before a route's name is another route, which the table does not price", () => {
    const call = { ...nothing, inputTokens: 1_000_000 };
    expect(
      priceProviderUsage({ ...call, model: "xai/grok-4.7" }).pricedBy,
    ).toBe("table");
    expect(
      priceProviderUsage({ ...call, model: "litellm_proxy/xai/grok-4.7" }),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });

  test("a table price beats operator rates already stored for the same name", () => {
    const model = "us.anthropic.claude-haiku-5-5";
    const call = {
      ...nothing,
      model,
      inputTokens: 50_000,
      outputTokens: 1_000_000,
    };
    const book = {
      [model]: { input: 9, output: 9, setAt: "2026-12-01T00:00:00Z" },
    };
    const priced = priceProviderUsage(call, book);
    expect(priced.pricedBy).toBe("table");
    // $0.11 in, $0.55 out: the card's amount, not $9 each.
    expect(priced.costUsd).toBeCloseTo(0.0055 + 0.55, 9);
    expect(priced).toEqual(priceProviderUsage(call));
  });

  test("a route no page confirmed is priced by nothing, though the name past its first / is on a card, and takes the operator's rates", () => {
    const unconfirmed = [
      "perplexity/xai/grok-4.3",
      "perplexity/xai/grok-4.20-reasoning",
      "perplexity/xai/grok-4.20-non-reasoning",
      "perplexity/xai/grok-4.20-multi-agent",
      "vertex_ai/gemini-3.1-pro-preview-customtools",
    ];
    for (const model of unconfirmed) {
      expect([
        model,
        priceProviderUsage({ ...nothing, model, inputTokens: 1_000_000 }),
        modelBillingRefusal(model, "per_token", "public", true),
      ]).toEqual([model, { costUsd: 0, pricedBy: "unknown" }, null]);
    }
  });

  test("takes no operator rates; a route no page confirmed does", () => {
    expect(
      modelBillingRefusal("xai/grok-4.7", "per_token", "public", true),
    ).toBe("rates are refused for a model the price tables price");
    expect(
      modelBillingRefusal(
        "anthropic.claude-sonnet-4-5-20250929-v1:0",
        "per_token",
        "public",
        true,
      ),
    ).toBeNull();
  });
});

describe("the tiered table as read from the pages on 2026-12-16 and 2026-12-18", () => {
  test("has every row at the rates of the confirmed csv, none at the snapshot's", () => {
    const part = (rate: number | undefined) =>
      rate === undefined ? "" : String(rate);
    // `bound`: whether a prompt of exactly `from_tokens` pays the tier's rate
    // (ge) or the shorter one's (gt); `until`: the card's last promotional day.
    const row = (
      card: TieredCard,
      name: string,
      from: number,
      rates: TieredRates,
      bound: string,
    ) =>
      [
        name,
        from,
        rates.input,
        rates.output,
        rates.cacheRead,
        rates.cacheWrite,
        rates.cacheWriteLong,
        bound,
        card.until,
      ]
        .map((cell) => (typeof cell === "string" ? cell : part(cell)))
        .join(",");
    const actual = Object.entries(TIERED_CARDS).flatMap(([name, card]) => [
      row(card, name, 0, card.base, ""),
      ...card.tiers.map((tier) =>
        row(card, name, tier.boundary, tier, tier.inclusive ? "ge" : "gt"),
      ),
    ]);
    const expected = readFileSync(
      join(import.meta.dir, "model-prices-tiered.expected.csv"),
      "utf8",
    )
      .trim()
      .split("\n")
      .slice(1);
    expect(expected.length).toBe(590);
    expect(actual.sort()).toEqual(expected.sort());
  });

  test("names the confirmed routes, each with its page and day", () => {
    expect(Object.keys(TIERED_CARDS).length).toBe(293);
    expect(TIERED_CARDS["xai/grok-4.7"]).toEqual({
      source: ["https://docs.grok.com/developers/models/grok-4.7"],
      checked: "2026-12-16",
      base: { input: 2, output: 6, cacheRead: 0.5 },
      tiers: [
        {
          boundary: 200_000,
          inclusive: true,
          input: 4,
          output: 12,
          cacheRead: 1,
        },
      ],
    });
    expect(TIERED_CARDS["azure/eu/gpt-5.4"]).toEqual({
      source: [
        "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT5%27",
      ],
      checked: "2026-12-16",
      base: { input: 2.75, output: 16.5, cacheRead: 0.275 },
      tiers: [
        {
          boundary: 272_000,
          inclusive: false,
          input: 5.5,
          output: 24.75,
          cacheRead: 0.55,
        },
      ],
    });
    expect(TIERED_CARDS["empiriolabs/qwen3-7-flash"]).toEqual({
      source: ["https://empiriolabs.ai/pricing"],
      checked: "2026-12-16",
      base: { input: 0.03, output: 0.13, cacheRead: 0.006 },
      tiers: [
        {
          boundary: 32_000,
          inclusive: false,
          input: 0.1,
          output: 0.4,
          cacheRead: 0.02,
        },
        {
          boundary: 256_000,
          inclusive: false,
          input: 0.2,
          output: 0.8,
          cacheRead: 0.04,
        },
      ],
    });
  });

  test("a boundary only the model maker's page gives is cited apart from the rates' page", () => {
    expect(TIERED_CARDS["us.anthropic.claude-haiku-5-5"]).toEqual({
      source: ["https://aws.amazon.com/bedrock/pricing/"],
      boundarySource:
        "https://platform.claude.com/docs/en/about-claude/pricing",
      checked: "2026-12-16",
      base: {
        input: 0.11,
        output: 0.55,
        cacheRead: 0.011,
        cacheWrite: 0.1375,
        cacheWriteLong: 0.22,
      },
      tiers: [
        {
          boundary: 100_000,
          inclusive: false,
          input: 0.55,
          output: 2.75,
          cacheRead: 0.055,
          cacheWrite: 0.6875,
          cacheWriteLong: 1.1,
        },
      ],
    });
    expect(TIERED_CARDS["azure_ai/grok-4.7"]?.boundarySource).toBe(
      "https://docs.grok.com/developers/models/grok-4.7",
    );
    expect(
      TIERED_CARDS["databricks/databricks-claude-haiku-5-5"],
    ).toMatchObject({
      boundarySource:
        "https://platform.claude.com/docs/en/about-claude/pricing",
      note: "list price at $0.07 per DBU; contract discounts excluded",
    });
  });

  test("an Azure row's boundary is OpenAI's, which Microsoft Learn says Azure uses; both pages are cited", () => {
    const boundarySource = [
      "https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure#short-context-and-long-context",
      "https://developers.openai.com/api/docs/pricing",
    ];
    const note = (zone: string) =>
      `${zone}; the 272,000-token boundary is OpenAI's, which Microsoft Learn says Azure OpenAI uses for each model, both read on 2026-12-18`;
    expect(TIERED_CARDS["azure/gpt-6-sol"]).toEqual({
      source: [
        "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT6%27",
      ],
      boundarySource,
      checked: "2026-12-18",
      note: `${note("Azure Global Standard deployment")}; a dated name takes the base model's rates, as Azure meters do not split by model version`,
      base: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
      tiers: [
        {
          boundary: 272_000,
          inclusive: false,
          input: 4,
          output: 15,
          cacheRead: 0.4,
          cacheWrite: 5,
        },
      ],
    });
    // Its Data Zone rates were read on 2026-12-16, the boundary on 2026-12-18.
    expect(TIERED_CARDS["azure/eu/gpt-5.5"]).toEqual({
      source: [
        "https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT5%27",
      ],
      boundarySource,
      checked: "2026-12-16",
      note: `${note("Azure Data Zone EU meters")}; a dated name takes the base model's rates, as Azure meters do not split by model version`,
      base: { input: 5.5, output: 33, cacheRead: 0.55 },
      tiers: [
        {
          boundary: 272_000,
          inclusive: false,
          input: 11,
          output: 49.5,
          cacheRead: 1.1,
        },
      ],
    });
  });

  test("a reseller's own page gives the boundary, and its rates are read on 2026-12-18", () => {
    expect(TIERED_CARDS["aihubmix/gpt-5.6-terra"]).toEqual({
      source: ["https://aihubmix.com/model/gpt-5.6-terra"],
      checked: "2026-12-18",
      note: "AIHubMix reseller price, the same on its model page and public models API",
      base: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2.5 },
      tiers: [
        {
          boundary: 272_000,
          inclusive: false,
          input: 4,
          output: 18,
          cacheRead: 0.4,
          cacheWrite: 5,
        },
      ],
    });
    expect(TIERED_CARDS["opencode_go/claude-haiku-5-5"]).toMatchObject({
      source: ["https://opencode.ai/console/go"],
      checked: "2026-12-18",
      base: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
      tiers: [{ boundary: 100_000, inclusive: false, input: 0.5, output: 2.5 }],
    });
  });

  test("a price guaranteed at least through 2026-12-31 has no last day: it is the same on 2027-01-01", () => {
    const { ratesFor } = tieredPrices(TIERED_CARDS);
    for (const name of [
      "gpt-6-astra-healthcare",
      "gpt-6-astra-law",
      "gpt-6-rosalind",
      "gpt-6.1-sol-healthcare",
      "gpt-6.2-astra-healthcare",
      "gpt-6.2-astra-law",
      "gpt-6.2-sol-healthcare",
    ]) {
      for (const tokens of [272_000, 272_001]) {
        const before = ratesFor(name, tokens, "2026-12-31");
        expect(before).toBeDefined();
        expect([name, ratesFor(name, tokens, "2027-01-01")]).toEqual([
          name,
          before,
        ]);
      }
    }
  });

  test("gpt-6.3-astra-law, whose page fixes the day its price ends, is priced through 2027-03-31 and not after", () => {
    const { ratesFor, names } = tieredPrices(TIERED_CARDS);
    expect(ratesFor("gpt-6.3-astra-law", 0, "2027-03-31")).toEqual({
      input: 8,
      output: 40,
      cacheRead: 0.4,
      cacheWrite: 10,
      cacheWriteLong: 20,
    });
    expect(ratesFor("gpt-6.3-astra-law", 0, "2027-04-01")).toBeUndefined();
    expect(names("gpt-6.3-astra-law", "2027-04-01")).toBe(false);
  });

  test("the cards read again or added on 2026-12-28 carry that day", () => {
    for (const name of [
      "azure/eu/gpt-5.6-luna",
      "azure/eu/gpt-5.6-sol",
      "azure/eu/gpt-5.6-terra",
      "gpt-6-astra-healthcare",
      "gpt-6-astra-law",
      "gpt-6-rosalind",
      "gpt-6.1-sol-healthcare",
      "gpt-6.2-astra-healthcare",
      "gpt-6.2-astra-law",
      "gpt-6.2-cyber",
      "gpt-6.2-sol-healthcare",
      "gpt-6.3-astra-law",
    ]) {
      expect([name, TIERED_CARDS[name]?.checked]).toEqual([name, "2026-12-28"]);
    }
  });

  test("leaves out the routes no page confirmed, a boundary only guessed, and the names the card tables price", () => {
    for (const name of [
      // Azure has no gpt-5.5 version dated 2026-04-23.
      "azure/gpt-5.5-2026-04-23",
      "azure/eu/gpt-5.5-2026-04-23",
      // No page says Azure Government uses OpenAI's boundary.
      "azure/us-gov/gpt-5.6-sol",
      // Databricks' page gives no length between its tiers and does not say
      // it uses OpenAI's.
      "databricks/databricks-gpt-5-6-sol",
      // Bedrock's page gives no tier past 200K.
      "anthropic.claude-sonnet-4-5-20250929-v1:0",
      // Priced by the OpenAI and Claude tables first.
      "gpt-6.2-sol",
      "claude-haiku-5-5",
    ]) {
      expect([name, Object.hasOwn(TIERED_CARDS, name)]).toEqual([name, false]);
    }
  });

  test("the names the card tables price first have the rates the pages gave on 2026-12-16", () => {
    // [name, short input, cached input, output, long input, cached, output]
    const pages: [string, ...number[]][] = [
      ["gpt-5.4", 2.5, 0.25, 15, 5, 0.5, 22.5],
      ["gpt-5.4-2026-03-05", 2.5, 0.25, 15, 5, 0.5, 22.5],
      ["gpt-5.4-pro", 30, 30, 180, 60, 60, 270],
      ["gpt-5.4-pro-2026-03-05", 30, 30, 180, 60, 60, 270],
      ["gpt-5.5", 5, 0.5, 30, 10, 1, 45],
      ["gpt-5.5-2026-04-23", 5, 0.5, 30, 10, 1, 45],
      ["gpt-5.5-pro", 30, 30, 180, 60, 60, 270],
      ["gpt-5.5-pro-2026-04-23", 30, 30, 180, 60, 60, 270],
      ["gpt-5.6-luna", 0.2, 0.02, 1.2, 0.4, 0.04, 1.8],
      ["gpt-5.6-sol", 5, 0.5, 30, 10, 1, 45],
      ["gpt-5.6-terra", 2, 0.2, 12, 4, 0.4, 18],
      ["gpt-6-astra", 10, 1, 50, 20, 2, 75],
      ["gpt-6-luna", 0.1, 0.01, 0.5, 0.2, 0.02, 0.75],
      ["gpt-6-sol", 2, 0.2, 10, 4, 0.4, 15],
      ["gpt-6.1-sol", 2, 0.1, 10, 4, 0.2, 15],
      ["gpt-6.1-terra", 1, 0.05, 5, 2, 0.1, 7.5],
      ["gpt-6.2-astra", 8, 0.4, 40, 16, 0.8, 60],
      ["gpt-6.2-sol", 2, 0.1, 10, 4, 0.2, 15],
    ];
    for (const [name, ...page] of pages) {
      const card = (tokens: number) => {
        const rates = openAiRatesFor(name, tokens);
        return [
          rates?.inputUsdPerMtok,
          rates?.cacheReadUsdPerMtok,
          rates?.outputUsdPerMtok,
        ];
      };
      expect([name, ...card(272_000), ...card(272_001)]).toEqual([
        name,
        ...page,
      ]);
    }
    expect(CLAUDE_CARDS["claude-haiku-5-5"]).toMatchObject({
      standard: {
        inputUsdPerMtok: 0.1,
        outputUsdPerMtok: 0.5,
        cacheReadUsdPerMtok: 0.01,
      },
      long: {
        aboveTokens: 100_000,
        rates: {
          inputUsdPerMtok: 0.5,
          outputUsdPerMtok: 2.5,
          cacheReadUsdPerMtok: 0.05,
        },
      },
    });
  });
});
