import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  chargedOn,
  chargeSettledUsage,
  JUDGE_MODEL_PRICES,
  modelBillingOf,
  type OperatorRates,
  PRICE_VERSION,
  type ProviderUsage,
  priceJudgmentUsage,
  priceProviderUsage,
  priceSettledUsage,
  priceVersionOf,
  storedModelRates,
} from "./model-prices.ts";
import {
  CLAUDE_CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M,
  CLAUDE_CARDS,
  CLAUDE_GEO_PERCENT,
  claudeCardsSchema,
  WEB_SEARCH_MICRO_USD,
} from "./model-prices-claude.ts";
import {
  OPENAI_CACHE_WRITE_12H,
  OPENAI_CACHE_WRITE_30M,
  OPENAI_CARDS,
  openAiCardsSchema,
  openAiNames,
} from "./model-prices-openai.ts";
import { ROUTE_ROWS } from "./model-prices-route.ts";
import {
  TIERED_CARDS,
  tieredNames,
  tieredRatesFor,
} from "./model-prices-tiered.ts";

const nothing = {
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

describe("priceProviderUsage", () => {
  test("prices every part at the model's rate, the hour-long cache writes at twice the input", () => {
    // claude-sonnet-5: $2 in, $10 out, $0.20 cache read per million.
    const { costUsd, pricedBy } = priceProviderUsage({
      ...nothing,
      model: "claude-sonnet-5",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheCreationInputTokens: 3_000_000,
      cacheCreation1hInputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
      estimated: false,
    });
    expect(pricedBy).toBe("table");
    // 2 + 10 + 2 × 2 × 1.25 + 1 × 2 × 2 + 0.2
    expect(costUsd).toBeCloseTo(21.2, 9);
  });

  test("a dated id is its own entry, and nothing else is matched by prefix", () => {
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-sonnet-4-5-20250929",
        outputTokens: 1_000_000,
      }),
    ).toEqual({ costUsd: 15, pricedBy: "table" });
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-sonnet-4-5-20990101",
        outputTokens: 1_000_000,
      }).pricedBy,
    ).toBe("unknown");
  });

  test("a fast answer pays the fast rates, cache multipliers on top", () => {
    // claude-opus-5-5 fast: $8 in, $40 out, $0.40 cache read per million.
    const { costUsd, pricedBy } = priceProviderUsage({
      ...nothing,
      model: "claude-opus-5-5",
      speed: "fast",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheCreationInputTokens: 2_000_000,
      cacheCreation1hInputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
    });
    expect(pricedBy).toBe("table");
    // 8 + 40 + 1 × 8 × 1.25 + 1 × 8 × 2 + 0.4
    expect(costUsd).toBeCloseTo(74.4, 9);
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-opus-5-5",
        outputTokens: 1_000_000,
      }).costUsd,
    ).toBe(20);
  });

  test("each web search adds $0.01; web fetch and code execution add nothing", () => {
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-sonnet-5",
        webSearchRequests: 3,
        webFetchRequests: 5,
        codeExecutionRequests: 7,
      }),
    ).toEqual({ costUsd: 0.03, pricedBy: "table" });
  });

  test("US-only inference pays 1.1x on every token rate, fast and cache ones included, but not on search fees", () => {
    const tokens = {
      ...nothing,
      model: "claude-opus-5-5",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheCreationInputTokens: 2_000_000,
      cacheCreation1hInputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
      webSearchRequests: 100,
    };
    // 4 + 20 + 1 × 4 × 1.25 + 1 × 4 × 2 + 0.2 = 37.2 in tokens, $1 in searches.
    expect(priceProviderUsage(tokens)).toEqual({
      costUsd: 38.2,
      pricedBy: "table",
    });
    const us = priceProviderUsage({ ...tokens, inferenceGeo: "us" });
    expect(us.pricedBy).toBe("table");
    expect(us.costUsd).toBeCloseTo(37.2 * 1.1 + 1, 9);
    // Fast: 74.4 in tokens (see above).
    expect(
      priceProviderUsage({ ...tokens, speed: "fast", inferenceGeo: "us" })
        .costUsd,
    ).toBeCloseTo(74.4 * 1.1 + 1, 9);
    // A whole micro-dollar figure stays whole, with nothing for the ledger's
    // ceil to round up.
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-opus-5",
        outputTokens: 1_000,
        inferenceGeo: "us",
      }).costUsd,
    ).toBe(0.0275);
  });

  test("a geo the table does not know pays the model's own rates at the highest geo multiplier", () => {
    for (const inferenceGeo of ["unknown", "eu", "US", "constructor"]) {
      expect([
        inferenceGeo,
        priceProviderUsage({
          ...nothing,
          model: "claude-sonnet-5",
          outputTokens: 1_000_000,
          inferenceGeo,
        }),
      ]).toEqual([inferenceGeo, { costUsd: 11, pricedBy: "table" }]);
    }
  });

  test("a model from before 4.6 pays standard rates whatever the geo says", () => {
    for (const inferenceGeo of ["us", "unknown"]) {
      expect(
        priceProviderUsage({
          ...nothing,
          model: "claude-haiku-4-5",
          outputTokens: 1_000_000,
          inferenceGeo,
        }),
      ).toEqual({ costUsd: 5, pricedBy: "table" });
    }
  });

  test("a model from before 4.6 past 200K input, cache included, has no amount at any speed; 4.6 and later keep theirs", () => {
    const at = (model: string, input: number) =>
      priceProviderUsage({
        ...nothing,
        model,
        inputTokens: input - 150_000,
        cacheCreationInputTokens: 100_000,
        cacheReadInputTokens: 50_000,
      });
    expect(at("claude-sonnet-4-5", 200_000).pricedBy).toBe("table");
    expect(at("claude-sonnet-4-5-20250929", 200_001)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
    // Operator rates stored for a card model do not take over past its window.
    expect(
      priceProviderUsage(
        { ...nothing, model: "claude-sonnet-4-5", inputTokens: 200_001 },
        { "claude-sonnet-4-5": { input: 1, output: 1, setAt: "" } },
      ),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-sonnet-4-5",
        speed: "turbo",
        inputTokens: 1_000_000,
      }),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
    expect(at("claude-sonnet-4-6", 900_000).pricedBy).toBe("table");
    expect(at("claude-opus-4-6", 900_000).pricedBy).toBe("table");
  });

  test("claude-sonnet-5-5 pays $2/$10 and a $0.10 cache read, half Sonnet 5's", () => {
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-sonnet-5-5",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadInputTokens: 1_000_000,
      }),
    ).toEqual({ costUsd: 12.1, pricedBy: "table" });
  });

  test.each(["claude-opus-4-1", "claude-opus-4-1-20250805"])(
    "%s pays $15/$75, $18.75 and $30 cache writes and a $1.50 cache read, up to its 200K window",
    (model) => {
      const one = (usage: Partial<typeof nothing>) =>
        priceProviderUsage({ ...nothing, ...usage, model });
      // Each rate on its own; the prompt parts at 100K so they stay in it.
      for (const [usage, costUsd] of [
        [{ inputTokens: 100_000 }, 1.5],
        [{ outputTokens: 100_000 }, 7.5],
        [{ cacheCreationInputTokens: 100_000 }, 1.875],
        [
          {
            cacheCreationInputTokens: 100_000,
            cacheCreation1hInputTokens: 100_000,
          },
          3,
        ],
        [{ cacheReadInputTokens: 100_000 }, 0.15],
      ] as const) {
        expect([usage, one(usage)]).toEqual([
          usage,
          { costUsd, pricedBy: "table" },
        ]);
      }
      // Before Claude 4.6: no geo multiple, and nothing past the window.
      expect(one({ inputTokens: 100_000, inferenceGeo: "us" }).costUsd).toBe(
        1.5,
      );
      expect(one({ inputTokens: 200_001 }).pricedBy).toBe("unknown");
    },
  );

  test("claude-fable-5-2 and claude-mythos-5-2 pay $8/$40 with a $0.20 cache read, and twice that fast", () => {
    for (const model of ["claude-fable-5-2", "claude-mythos-5-2"]) {
      const call = {
        ...nothing,
        model,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
        cacheReadInputTokens: 1_000_000,
      };
      expect([model, priceProviderUsage(call)]).toEqual([
        model,
        { costUsd: 48.2, pricedBy: "table" },
      ]);
      expect([model, priceProviderUsage({ ...call, speed: "fast" })]).toEqual([
        model,
        { costUsd: 96.4, pricedBy: "table" },
      ]);
    }
  });

  test("claude-haiku-5-5 pays $0.10/$0.50 up to a 100K prompt, cache included, and $0.50/$2.50 past it", () => {
    const at = (input: number) =>
      priceProviderUsage({
        ...nothing,
        model: "claude-haiku-5-5",
        inputTokens: input - 60_000,
        cacheCreationInputTokens: 40_000,
        cacheReadInputTokens: 20_000,
        outputTokens: 1_000_000,
      });
    const short = at(100_000);
    expect(short.pricedBy).toBe("table");
    // 40,000 × 0.1 + 40,000 × 0.1 × 1.25 + 20,000 × 0.01 + 1M × 0.5
    expect(short.costUsd).toBeCloseTo(0.5092, 9);
    const long = at(100_001);
    expect(long.pricedBy).toBe("table");
    // 40,001 × 0.5 + 40,000 × 0.5 × 1.25 + 20,000 × 0.05 + 1M × 2.5
    expect(long.costUsd).toBeCloseTo(2.5460005, 9);
  });
});

describe("a model name with a provider prefix", () => {
  const call = {
    ...nothing,
    inputTokens: 100_000,
    outputTokens: 100_000,
    cacheCreationInputTokens: 20_000,
    cacheCreation1hInputTokens: 10_000,
    cacheReadInputTokens: 10_000,
  };

  test("anthropic/ before a Claude card's name, or openai/ before an OpenAI card's, is that card's own route", () => {
    for (const [prefixed, bare] of [
      ["anthropic/claude-sonnet-5-5", "claude-sonnet-5-5"],
      ["openai/gpt-5.5-2026-04-23", "gpt-5.5-2026-04-23"],
    ] as const) {
      const expected = priceProviderUsage({ ...call, model: bare });
      expect(expected.pricedBy).toBe("table");
      expect([
        prefixed,
        priceProviderUsage({ ...call, model: prefixed }),
      ]).toEqual([prefixed, expected]);
    }
    // A tier is the bare model's multiple too.
    expect(
      priceProviderUsage({
        ...call,
        model: "anthropic/claude-opus-5-5",
        speed: "fast",
      }),
    ).toEqual(
      priceProviderUsage({ ...call, model: "claude-opus-5-5", speed: "fast" }),
    );
  });

  test("any other route never borrows a card or a tiered route's rates: its name is priced as it came", () => {
    for (const model of [
      "example_cloud/gpt-5.5",
      "example_cloud/claude-opus-5-5",
      "snowflake/claude-sonnet-5-5",
      "github_copilot/gpt-5.5",
      "gateway/claude-sonnet-5-5",
      "litellm_proxy/xai/grok-4.7",
      // Each provider's prefix is its own cards' route only.
      "anthropic/gpt-5.5",
      "openai/claude-sonnet-5-5",
      "anthropic/anthropic/claude-sonnet-5-5",
    ]) {
      expect([model, priceProviderUsage({ ...call, model })]).toEqual([
        model,
        { costUsd: 0, pricedBy: "unknown" },
      ]);
    }
    // The tiered route itself is priced, as its page gives it.
    expect(
      priceProviderUsage({ ...call, model: "xai/grok-4.7" }).pricedBy,
    ).toBe("table");
  });

  test("claude-opus-5-6 and claude-sonnet-5-6 are priced at the page's rates, as their Bedrock and Foundry names are", () => {
    const call = {
      ...nothing,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    };
    // Opus 5.6: $4 in, $20 out; Sonnet 5.6: $2 in, $10 out.
    for (const [model, cost] of [
      ["claude-opus-5-6", 24],
      ["claude-sonnet-5-6", 12],
      ["azure_ai/claude-opus-5-6", 24],
      ["azure_ai/claude-sonnet-5-6", 12],
      ["bedrock/claude_platform/claude-opus-5-6", 24],
      ["global.anthropic.claude-sonnet-5-6", 12],
    ] as const) {
      expect([model, priceProviderUsage({ ...call, model })]).toEqual([
        model,
        { costUsd: cost, pricedBy: "table" },
      ]);
    }
  });

  test("claude-opus-5-6 fast is 2x, $8 in and $40 out, but not on the name of a route Google sets the price of", () => {
    const call = {
      ...nothing,
      speed: "fast",
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    };
    expect(
      priceProviderUsage({ ...call, model: "claude-opus-5-6" }).costUsd,
    ).toBe(48);
    expect(CLAUDE_CARDS["claude-opus-5-6"]?.checked).toBe("2026-12-28");
    const google = "vertex_ai/claude-opus-5-6";
    expect(priceProviderUsage({ ...call, model: google })).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
    // An operator's rates there take the multiple of a route no card names.
    const book = {
      [google]: { input: 4, output: 20, setAt: "2026-12-01T00:00:00Z" },
    };
    expect(
      priceProviderUsage({ ...call, model: google }, book).costUsd,
    ).toBeCloseTo(24 * 2.5, 9);
  });

  test("a name no hand table has a row for stays unknown: another region's id, a date no page confirmed, a changed case or an arbitrary prefix", () => {
    for (const model of [
      // Bedrock's page names no tier past 200K for sonnet-4-5, and the list has no row for the models before 4.1.
      "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      "us.anthropic.claude-opus-4-20250514-v1:0",
      // A gateway's prefix in front of a Bedrock name is no route's own.
      "bedrock/us.anthropic.claude-opus-5",
      // Azure has no gpt-5.5 of 2026-04-23.
      "azure/gpt-5.5-2026-04-23",
      "Azure/gpt-5.1",
      "mirror/azure/gpt-5.1",
    ]) {
      expect([
        model,
        priceProviderUsage({ ...nothing, model, inputTokens: 1_000_000 }),
      ]).toEqual([model, { costUsd: 0, pricedBy: "unknown" }]);
    }
  });

  test("stays unknown when the name past it is no card", () => {
    for (const model of [
      "openai/werft-test-model-nothing-prices",
      "gateway/anthropic-eu/claude-sonnet-5-5",
      "/claude-sonnet-5-5",
      "claude-sonnet-5-5/",
      "openai/constructor",
      "anthropic/Claude-Sonnet-5-5",
    ]) {
      expect([model, priceProviderUsage({ ...call, model })]).toEqual([
        model,
        { costUsd: 0, pricedBy: "unknown" },
      ]);
    }
    // Past its card, a prefixed name is as unknown as the bare one.
    expect(
      priceProviderUsage({
        ...nothing,
        model: "anthropic/claude-sonnet-4-5",
        inputTokens: 300_000,
      }),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });

  test("a settlement is priced when the answer alone carries it", () => {
    const usage = {
      ...nothing,
      model: "anthropic/claude-sonnet-5-5",
      outputTokens: 1_000_000,
    };
    expect(priceSettledUsage(usage, "claude-sonnet-5-5", "public")).toEqual({
      costUsd: 10,
      pricedBy: "table",
    });
  });

  test("a judgment model is priced by its name as it came only", () => {
    expect(
      priceJudgmentUsage({
        ...nothing,
        model: "openai/gpt-6-luna",
        inputTokens: 600,
      }),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });
});

describe("priceJudgmentUsage", () => {
  test("gpt-6-luna charges $0.10 a million input tokens and nothing for output", () => {
    expect(
      priceJudgmentUsage({
        ...nothing,
        model: "gpt-6-luna",
        inputTokens: 600,
        outputTokens: 5,
        speed: "unknown",
        inferenceGeo: "unknown",
      }),
    ).toEqual({ costUsd: 0.00006, pricedBy: "table" });
  });

  test("gpt-6-luna charges a cache write $0.125 a million tokens", () => {
    expect(
      priceJudgmentUsage({
        ...nothing,
        model: "gpt-6-luna",
        cacheCreationInputTokens: 200_000,
      }),
    ).toEqual({ costUsd: 0.025, pricedBy: "table" });
  });

  test("gpt-6-luna charges the long rate on all input past 272K, cached ones counted", () => {
    const priced = (inputTokens: number) =>
      priceJudgmentUsage({
        ...nothing,
        model: "gpt-6-luna",
        inputTokens,
        outputTokens: 5,
        cacheCreationInputTokens: 100_000,
        cacheReadInputTokens: 100_000,
      }).costUsd;
    expect(priced(72_000)).toBeCloseTo(0.0297, 12);
    expect(priced(72_001)).toBeCloseTo(0.0594002, 12);
  });
});

// Figures from https://developers.openai.com/api/docs/pricing, checked
// 2026-11-12; the same URL and date sit in the table in model-prices-openai.ts.
describe("priceProviderUsage for an OpenAI model", () => {
  const openAi = { ...nothing, speed: "standard", inferenceGeo: "unknown" };

  test("prices input, cached input and output at the model's rates, whatever the geo", () => {
    // gpt-5.5: $5 in, $0.50 cached, $30 out per million.
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5",
        inputTokens: 100_000,
        cacheReadInputTokens: 100_000,
        outputTokens: 100_000,
      }),
    ).toEqual({ costUsd: 0.5 + 0.05 + 3, pricedBy: "table" });
  });

  test("a dated snapshot prices as its base, and only a date suffix does", () => {
    const call = { ...openAi, outputTokens: 1_000_000 };
    expect(
      priceProviderUsage({ ...call, model: "gpt-5.5-2026-04-23" }),
    ).toEqual({ costUsd: 30, pricedBy: "table" });
    expect(
      priceProviderUsage({ ...call, model: "gpt-5.5-preview" }),
    ).toMatchObject({ pricedBy: "unknown" });
  });

  test("a Healthcare configuration is not its base model's card: the OpenAI table does not name it, whatever the other tables do", () => {
    for (const model of [
      "gpt-6.3-astra-healthcare",
      "gpt-6.2-sol-healthcare",
    ]) {
      expect(Object.hasOwn(OPENAI_CARDS, model)).toBe(false);
      expect([model, openAiNames(model)]).toEqual([model, false]);
    }
  });

  test("a prompt past 272K input tokens, cache included, pays the long-context card on every part", () => {
    // gpt-5.5 long: $10 in, $1 cached, $45 out.
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5",
        inputTokens: 72_000,
        cacheReadInputTokens: 201_000,
        outputTokens: 1_000_000,
      }),
    ).toEqual({ costUsd: 0.72 + 0.201 + 45, pricedBy: "table" });
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5",
        inputTokens: 72_000,
        cacheReadInputTokens: 200_000,
        outputTokens: 1_000_000,
      }).costUsd,
    ).toBeCloseTo(0.36 + 0.1 + 30, 9);
  });

  test("a model the table does not name, or one past a card with no long-context rates, has no amount at any speed", () => {
    // gpt-5.4-mini, gpt-5.2-pro and chat-latest have no long card.
    for (const model of [
      "gpt-9",
      "gpt-5.4-mini",
      "gpt-5.2-pro",
      "chat-latest",
    ]) {
      for (const speed of ["standard", "fast", "ultrafast", "turbo"]) {
        const call = {
          ...openAi,
          model,
          speed,
          outputTokens: 1_000_000,
          cacheCreationInputTokens: 1_000,
          cacheCreation1hInputTokens: 1_000,
          webSearchRequests: 2,
        };
        expect([
          model,
          speed,
          priceProviderUsage({ ...call, inputTokens: 272_001 }),
        ]).toEqual([model, speed, { costUsd: 0, pricedBy: "unknown" }]);
        // Up to its card's length a model the table names is the table's.
        expect([
          model,
          speed,
          priceProviderUsage({ ...call, inputTokens: 270_000 }).pricedBy,
        ]).toEqual([model, speed, model === "gpt-9" ? "unknown" : "table"]);
      }
    }
  });

  test("a cache write costs 1.25x the input rate, a 12-hour one 2.5x", () => {
    const plain = priceProviderUsage({
      ...openAi,
      model: "gpt-6.1-sol",
      inputTokens: 100_000,
    }).costUsd;
    const written = priceProviderUsage({
      ...openAi,
      model: "gpt-6.1-sol",
      cacheCreationInputTokens: 100_000,
    }).costUsd;
    const twelveHours = priceProviderUsage({
      ...openAi,
      model: "gpt-6.1-sol",
      cacheCreationInputTokens: 100_000,
      cacheCreation1hInputTokens: 100_000,
    }).costUsd;
    expect(written).toBeCloseTo(plain * 1.25, 9);
    expect(twelveHours).toBeCloseTo(plain * 2.5, 9);
  });

  test("the fast speed doubles the token cost", () => {
    const call = { ...openAi, model: "gpt-6.1-sol", outputTokens: 100_000 };
    expect(priceProviderUsage({ ...call, speed: "fast" }).costUsd).toBeCloseTo(
      priceProviderUsage(call).costUsd * 2,
      9,
    );
  });

  test("gpt-5.5 fast is 2.5x its standard rates, as the Fast tab lists them", () => {
    // Fast tab: $12.50 in, $1.25 cached, $75 out.
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5",
        speed: "fast",
        inputTokens: 100_000,
        cacheReadInputTokens: 100_000,
        outputTokens: 100_000,
      }).costUsd,
    ).toBeCloseTo(1.25 + 0.125 + 7.5, 9);
  });

  test("gpt-5.6-sol pays the page's $5 in, $0.50 cached, $30 out, not the $4, $0.40 and $20 the table held", () => {
    // Standard tab: $5 in, $0.50 cached, $6.25 30-minute write, $30 out; long
    // (>272K): $10 in, $45 out; Fast tab: $10 in, $1 cached, $60 out
    // (checked 2026-12-05). Before: 100K of each cost 0.4 + 0.04 + 2 = 2.44
    // (fast 4.88), and 300K in with 1M out cost 2.4 + 30 = 32.4.
    const sol = { ...openAi, model: "gpt-5.6-sol" };
    const tenth = {
      inputTokens: 100_000,
      cacheReadInputTokens: 100_000,
      outputTokens: 100_000,
    };
    expect(priceProviderUsage({ ...sol, ...tenth }).costUsd).toBeCloseTo(
      0.5 + 0.05 + 3,
      9,
    );
    expect(
      priceProviderUsage({ ...sol, ...tenth, speed: "fast" }).costUsd,
    ).toBeCloseTo(1 + 0.1 + 6, 9);
    expect(
      priceProviderUsage({
        ...sol,
        inputTokens: 300_000,
        outputTokens: 1_000_000,
      }).costUsd,
    ).toBeCloseTo(3 + 45, 9);
    expect(
      priceProviderUsage({
        ...sol,
        cacheCreationInputTokens: 100_000,
      }).costUsd,
    ).toBeCloseTo(0.625, 9);
  });

  test("the Ultrafast tier is 6x the standard rates, long context and cache writes included", () => {
    // Ultrafast tab, gpt-6-astra: $60 in, $6 cached, $300 out; long $120 in,
    // $450 out; a 30-minute write $75. gpt-6.1-sol long: $24 in, $90 out.
    const astra = { ...openAi, model: "gpt-6-astra", speed: "ultrafast" };
    const short = priceProviderUsage({
      ...astra,
      inputTokens: 100_000,
      cacheReadInputTokens: 100_000,
      outputTokens: 100_000,
    });
    expect(short.pricedBy).toBe("table");
    expect(short.costUsd).toBeCloseTo(6 + 0.6 + 30, 9);
    expect(
      priceProviderUsage({
        ...astra,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }).costUsd,
    ).toBeCloseTo(120 + 450, 9);
    expect(
      priceProviderUsage({ ...astra, cacheCreationInputTokens: 100_000 })
        .costUsd,
    ).toBeCloseTo(7.5, 9);
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-6.1-sol",
        speed: "ultrafast",
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }).costUsd,
    ).toBeCloseTo(24 + 90, 9);
  });

  // A tier the page adds later, or one the answer names in a way the proxy does
  // not map, may be dearer than fast: it is priced at the highest
  // known multiple.
  test("a tier the model's card does not list is priced at the highest known multiple, not the fast one", () => {
    const call = { ...openAi, model: "gpt-5.5", outputTokens: 100_000 };
    const standard = priceProviderUsage(call).costUsd;
    for (const speed of ["ultrafast", "unknown", "turbo", "constructor"]) {
      expect(priceProviderUsage({ ...call, speed }).costUsd).toBeCloseTo(
        standard * 6,
        9,
      );
    }
    // A model on neither speed tab pays the same for a `fast` answer.
    const nano = {
      ...openAi,
      model: "gpt-5.4-nano",
      outputTokens: 1_000_000,
    };
    expect(priceProviderUsage({ ...nano, speed: "fast" }).costUsd).toBeCloseTo(
      priceProviderUsage(nano).costUsd * 6,
      9,
    );
  });

  test("a Pro model is priced from its own card, a cache read at the input rate", () => {
    // gpt-5.5-pro: $30 in, no cached rate, $180 out; long $60 in, $270 out.
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5-pro",
        inputTokens: 100_000,
        cacheReadInputTokens: 100_000,
        outputTokens: 100_000,
      }),
    ).toEqual({ costUsd: 3 + 3 + 18, pricedBy: "table" });
    expect(
      priceProviderUsage({
        ...openAi,
        model: "gpt-5.5-pro-2026-04-23",
        inputTokens: 300_000,
        outputTokens: 100_000,
      }),
    ).toEqual({ costUsd: 18 + 27, pricedBy: "table" });
  });

  test("every card names its source page and the day it was checked", () => {
    for (const [model, entry] of Object.entries(OPENAI_CARDS)) {
      expect([model, entry.source, entry.checked]).toEqual([
        model,
        "https://developers.openai.com/api/docs/pricing",
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      ]);
    }
  });

  test("the card schema refuses a card that would undercharge or lose its source", () => {
    const rates = {
      inputUsdPerMtok: 2,
      outputUsdPerMtok: 10,
      cacheReadUsdPerMtok: 0.2,
    };
    const good = {
      source: "https://developers.openai.com/api/docs/pricing",
      checked: "2026-11-12",
      short: rates,
      speeds: { fast: 2 },
    };
    expect(openAiCardsSchema.safeParse({ m: good }).success).toBe(true);
    for (const bad of [
      { ...good, short: { ...rates, inputUsdPerMtok: -1 } },
      { ...good, short: { ...rates, outputUsdPerMtok: Number.NaN } },
      { ...good, long: { ...rates, outputUsdPerMtok: 9 } },
      { ...good, speeds: { fast: 0.5 } },
      { ...good, speeds: { standard: 2 } },
      { ...good, checked: "2026-13-01" },
      { ...good, checked: undefined },
      { ...good, source: "http://developers.openai.com/api/docs/pricing" },
      { ...good, short: { ...rates, cacheWriteUsdPerMtok: 1 } },
    ]) {
      expect([bad, openAiCardsSchema.safeParse({ m: bad }).success]).toEqual([
        bad,
        false,
      ]);
    }
  });

  test("every Claude card names its source page and the day it was checked", () => {
    for (const [model, entry] of Object.entries(CLAUDE_CARDS)) {
      expect([model, entry.source, entry.checked]).toEqual([
        model,
        "https://platform.claude.com/docs/en/about-claude/pricing",
        expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      ]);
    }
  });

  test("the Claude card schema refuses a card that would undercharge or lose its source", () => {
    const rates = {
      inputUsdPerMtok: 2,
      outputUsdPerMtok: 10,
      cacheReadUsdPerMtok: 0.2,
    };
    const good = {
      source: "https://platform.claude.com/docs/en/about-claude/pricing",
      checked: "2026-11-13",
      standard: rates,
      fast: 2,
      geo: true,
    };
    const long = {
      aboveTokens: 100_000,
      rates: { ...rates, outputUsdPerMtok: 20 },
    };
    const { fast: _, ...slow } = good;
    expect(claudeCardsSchema.safeParse({ m: good }).success).toBe(true);
    expect(claudeCardsSchema.safeParse({ m: { ...slow, long } }).success).toBe(
      true,
    );
    for (const bad of [
      { ...good, standard: { ...rates, inputUsdPerMtok: -1 } },
      { ...good, standard: { ...rates, cacheReadUsdPerMtok: 0 } },
      { ...good, standard: { ...rates, outputUsdPerMtok: Number.NaN } },
      { ...slow, long: { ...long, rates: { ...rates, outputUsdPerMtok: 9 } } },
      { ...slow, long: { ...long, aboveTokens: 0 } },
      // A fast call would be charged its standard-length rates past the threshold.
      { ...good, long },
      { ...good, fast: 0.5 },
      // Fast mode is premium pricing: 1x would charge a fast call standard rates.
      { ...good, fast: 1 },
      { ...good, geo: undefined },
      { ...good, checked: "2026-13-01" },
      { ...good, checked: undefined },
      {
        ...good,
        source: "http://platform.claude.com/docs/en/about-claude/pricing",
      },
      { ...good, standard: { ...rates, cacheWriteUsdPerMtok: 1 } },
    ]) {
      expect([bad, claudeCardsSchema.safeParse({ m: bad }).success]).toEqual([
        bad,
        false,
      ]);
    }
  });

  test("a web search adds its call fee to the tokens", () => {
    const call = {
      ...openAi,
      model: "gpt-5.5",
      inputTokens: 100,
      outputTokens: 100,
    };
    expect(
      priceProviderUsage({ ...call, webSearchRequests: 1 }).costUsd -
        priceProviderUsage(call).costUsd,
    ).toBeCloseTo(0.01, 9);
  });

  test("a model the Claude table names keeps its own rates and Claude's cache writes when its speed is not one the table has", () => {
    // $25 out at the highest multiple either table has (6x).
    expect(
      priceProviderUsage({
        ...nothing,
        model: "claude-opus-5",
        speed: "turbo",
        outputTokens: 1_000_000,
        cacheCreationInputTokens: 0,
      }),
    ).toEqual({ costUsd: 150, pricedBy: "table" });
    const hourLong = priceProviderUsage({
      ...nothing,
      model: "claude-opus-5",
      speed: "turbo",
      cacheCreationInputTokens: 1_000_000,
      cacheCreation1hInputTokens: 1_000_000,
    });
    const input = priceProviderUsage({
      ...nothing,
      model: "claude-opus-5",
      speed: "turbo",
      inputTokens: 1_000_000,
    });
    expect(hourLong.costUsd).toBeCloseTo(input.costUsd * 2, 9);
  });

  test("claude-opus-4-8 keeps its $5/$25 and $0.50 cache read, and has no fast mode: a fast answer pays the highest multiple, not 2x", () => {
    // The pricing page's fast mode lists Fable 5.2, Mythos 5.2, Opus 5.5 and
    // Opus 5 only (checked 2026-12-05). The table held fast: 2, which priced
    // this call at $50; it is now `$25 × 6`.
    const call = { ...nothing, model: "claude-opus-4-8" };
    expect(
      priceProviderUsage({
        ...call,
        inputTokens: 1_000_000,
        cacheReadInputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toEqual({ costUsd: 30.5, pricedBy: "table" });
    expect(
      priceProviderUsage({ ...call, speed: "fast", outputTokens: 1_000_000 }),
    ).toEqual({ costUsd: 150, pricedBy: "table" });
  });
});

test("a table model's cache write is multiplied in the order it always was, to the last bit of the charge", () => {
  // 24 short writes at $0.10 input and 1.25x: (24 x 0.1) x 1.25, which a
  // numeric column rounds up to 4 micro-dollars, not 24 x (0.1 x 1.25) = 3.
  const { costUsd } = priceProviderUsage({
    ...nothing,
    model: "claude-haiku-5-5",
    cacheCreationInputTokens: 24,
  });
  expect(costUsd).toBe((24 * 0.1 * 1.25) / 1_000_000);
  expect(costUsd).toBeGreaterThan(0.000003);
});

// Figures from https://developers.openai.com/api/docs/pricing, read 2026-12-15.
describe("an OpenAI model the table gained on 2026-12-15", () => {
  const openAi = { ...nothing, speed: "standard", inferenceGeo: "unknown" };
  const cost = (model: string, part: Partial<ProviderUsage>) =>
    priceProviderUsage({ ...openAi, model, ...part }).costUsd;
  /** Each page rate, read off what a call of that part costs, to the micro-dollar. */
  const rateCard = (model: string) => {
    const micro = (value: number) => Math.round(value * 1e6) / 1e6;
    const hundredK = 100_000;
    return {
      input: micro(cost(model, { inputTokens: hundredK }) * 10),
      cacheRead: micro(cost(model, { cacheReadInputTokens: hundredK }) * 10),
      output: micro(cost(model, { outputTokens: hundredK }) * 10),
      write30m: micro(cost(model, { cacheCreationInputTokens: hundredK }) * 10),
      write12h: micro(
        cost(model, {
          cacheCreationInputTokens: hundredK,
          cacheCreation1hInputTokens: hundredK,
        }) * 10,
      ),
      longInput: micro(cost(model, { inputTokens: 1_000_000 })),
      longCacheRead: micro(cost(model, { cacheReadInputTokens: 1_000_000 })),
      longOutput: micro(
        cost(model, { inputTokens: 300_000, outputTokens: 1_000_000 }) -
          cost(model, { inputTokens: 300_000 }),
      ),
    };
  };
  const speedMultiples = (model: string) =>
    (["fast", "ultrafast"] as const).map(
      (speed) =>
        Math.round(
          (cost(model, { speed, outputTokens: 100_000 }) /
            cost(model, { outputTokens: 100_000 })) *
            1e6,
        ) / 1e6,
    );

  test("gpt-6.3-astra pays $8 in, $0.40 cached, $40 out, and $16, $0.80, $60 past 272K", () => {
    expect(rateCard("gpt-6.3-astra")).toEqual({
      input: 8,
      cacheRead: 0.4,
      output: 40,
      write30m: 10,
      write12h: 20,
      longInput: 16,
      longCacheRead: 0.8,
      longOutput: 60,
    });
    // Fast is 2x on the page; Ultrafast is not listed, so the top multiple.
    expect(speedMultiples("gpt-6.3-astra")).toEqual([2, 6]);
    expect(OPENAI_CARDS["gpt-6.3-astra"]?.checked).toBe("2026-12-15");
  });

  test("gpt-6.2-astra pays $8 in, $0.40 cached, $40 out, and $16, $0.80, $60 past 272K; Ultrafast is 6x", () => {
    expect(rateCard("gpt-6.2-astra")).toEqual({
      input: 8,
      cacheRead: 0.4,
      output: 40,
      write30m: 10,
      write12h: 20,
      longInput: 16,
      longCacheRead: 0.8,
      longOutput: 60,
    });
    // The page's promotion is 3x until 2027-02-28; the table keeps 6x.
    expect(speedMultiples("gpt-6.2-astra")).toEqual([2, 6]);
    expect(OPENAI_CARDS["gpt-6.2-astra"]?.speeds).toEqual({
      fast: 2,
      ultrafast: 6,
    });
    expect(OPENAI_CARDS["gpt-6.2-astra"]?.checked).toBe("2026-12-15");
  });

  test("gpt-6.2-sol pays $2 in, $0.10 cached, $10 out, and $4, $0.20, $15 past 272K; Ultrafast is 6x", () => {
    expect(rateCard("gpt-6.2-sol")).toEqual({
      input: 2,
      cacheRead: 0.1,
      output: 10,
      write30m: 2.5,
      write12h: 5,
      longInput: 4,
      longCacheRead: 0.2,
      longOutput: 15,
    });
    expect(speedMultiples("gpt-6.2-sol")).toEqual([2, 6]);
    expect(OPENAI_CARDS["gpt-6.2-sol"]?.speeds).toEqual({
      fast: 2,
      ultrafast: 6,
    });
    expect(OPENAI_CARDS["gpt-6.2-sol"]?.checked).toBe("2026-12-15");
  });

  test("chat-latest pays $5 in, $0.50 cached, $30 out, has no long-context card, and no speed tab", () => {
    const { longInput, longCacheRead, longOutput, ...short } =
      rateCard("chat-latest");
    expect(short).toEqual({
      input: 5,
      cacheRead: 0.5,
      output: 30,
      write30m: 6.25,
      write12h: 12.5,
    });
    // Past 272K the card has no rates, and nothing else prices the call.
    expect([longInput, longCacheRead, longOutput]).toEqual([0, 0, 0]);
    expect(
      priceProviderUsage({
        ...openAi,
        model: "chat-latest",
        inputTokens: 300_000,
      }),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
    expect(OPENAI_CARDS["chat-latest"]?.speeds).toEqual({});
    expect(speedMultiples("chat-latest")).toEqual([6, 6]);
    expect(OPENAI_CARDS["chat-latest"]?.checked).toBe("2026-12-15");
  });
});

// OpenAI ended gpt-5, gpt-5-mini, gpt-5-nano, gpt-5-pro and o3-pro on
// 2026-12-11 and the table dropped their cards. Without the LiteLLM
// snapshot nothing prices them unless an operator sets their rates.
describe("a model OpenAI ended on 2026-12-11", () => {
  const ENDED = ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-pro", "o3-pro"];

  test("is no card and has no price: refused on a public connection, free inside the operator's network", () => {
    for (const model of ENDED) {
      expect([model, Object.hasOwn(OPENAI_CARDS, model)]).toEqual([
        model,
        false,
      ]);
      const call = { ...nothing, model, outputTokens: 1_000_000 };
      expect(priceProviderUsage(call)).toEqual({
        costUsd: 0,
        pricedBy: "unknown",
      });
      expect(modelBillingOf(model, { network: "public" })).toEqual({
        billing: "per_token",
        basis: "unpriced",
      });
      expect(modelBillingOf(model, { network: "private" })).toEqual({
        billing: "none",
        basis: "private_unlisted",
      });
    }
  });
});

describe("a model neither table names", () => {
  const listed = "acme-chat-flat-rates";
  const [input, output, cacheRead] = [3, 15, 0.3];
  const rates = storedModelRates({
    [listed]: {
      billing: "per_token",
      rates: { input: "3", output: "15", cache_read: "0.3" },
      changed_at: "2026-12-15T10:00:00.000Z",
    },
  });
  const unknownModel = "no-table-and-no-operator-names-this";
  const unpriced = { costUsd: 0, pricedBy: "unknown" } as const;

  test("has no price but the rates an operator set for it on the call's connection", () => {
    const call = {
      ...nothing,
      model: listed,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
    };
    expect(priceProviderUsage(call)).toEqual(unpriced);
    const priced = priceProviderUsage(call, rates);
    expect(priced.pricedBy).toBe("admin");
    expect(priced.costUsd).toBeCloseTo(input + output + cacheRead, 9);
  });

  test("an operator's rates still pay the dearest multiple off the standard speed and the global geo", () => {
    const call = { ...nothing, model: listed, outputTokens: 1_000_000 };
    expect(
      priceProviderUsage({ ...call, inferenceGeo: "unknown" }, rates).costUsd,
    ).toBeCloseTo(output * 1.1, 9);
    // It may be an OpenAI call: fast is gpt-5.5's 2.5x, and a tier past fast
    // the highest multiple that table knows.
    for (const [speed, multiple] of [
      ["fast", 2.5],
      ["ultrafast", 6],
      ["turbo", 6],
      ["unknown", 6],
    ] as const) {
      expect(priceProviderUsage({ ...call, speed }, rates).costUsd).toBeCloseTo(
        output * multiple,
        9,
      );
    }
  });

  test("a cache write an operator's rates leave out costs the dearer provider's multiple of the input rate", () => {
    const written = (hourLong: number) =>
      priceProviderUsage(
        {
          ...nothing,
          model: listed,
          cacheCreationInputTokens: 1_000_000,
          cacheCreation1hInputTokens: hourLong,
        },
        rates,
      ).costUsd;
    // OpenAI's 30 minutes (1.25x) and 12 hours (2.5x).
    expect(written(0)).toBeCloseTo(input * 1.25, 9);
    expect(written(1_000_000)).toBeCloseTo(input * 2.5, 9);
  });

  test("a model the tables name is never priced past its card", () => {
    // gpt-5.4-mini has no long-context card.
    const past = priceProviderUsage({
      ...nothing,
      model: "gpt-5.4-mini",
      inputTokens: 300_000,
    });
    expect(past.pricedBy).toBe("unknown");
    expect(
      priceProviderUsage({ ...nothing, model: "claude-sonnet-5" }).pricedBy,
    ).toBe("table");
  });

  test("a judgment model the table does not name has no amount", () => {
    expect(
      priceJudgmentUsage({
        ...nothing,
        model: unknownModel,
        inputTokens: 1_000_000,
      }),
    ).toEqual(unpriced);
    // A session model's entry is not a judgment model's.
    expect(priceJudgmentUsage({ ...nothing, model: listed }).pricedBy).toBe(
      "unknown",
    );
  });
});

// What a call costs, against rules written apart from the tables. A
// model nothing prices has no amount and no other model's rate stands in;
// a price never falls as the tokens grow; a settlement is the
// dearer of two priced models, or has none; and a speed, geo or cache write
// a card does not list pays the dearest multiple the cards give it, no less
// and no more.
describe("what a call costs, whatever it used", () => {
  const UNPRICED = { costUsd: 0, pricedBy: "unknown" } as const;
  const CARD_NAMES = [
    ...Object.keys(CLAUDE_CARDS),
    ...Object.keys(OPENAI_CARDS),
  ];
  /** A route's own names, each priced by its page's tiers. */
  const TIERED_NAMES = Object.keys(TIERED_CARDS).filter((name) =>
    tieredNames(name),
  );
  const JUDGES = new Set(Object.keys(JUDGE_MODEL_PRICES));
  /** No table or judgment entry starts so. */
  const NOTHING_PRICES = "werft-priced-by-nothing-";
  /** A tiered route whose page gives no cache write rate at any length. */
  const TIERED_ONLY = TIERED_NAMES.find((name) =>
    [TIERED_CARDS[name]?.base, ...(TIERED_CARDS[name]?.tiers ?? [])].every(
      (rates) =>
        rates?.cacheWrite === undefined && rates?.cacheWriteLong === undefined,
    ),
  );
  if (TIERED_ONLY === undefined)
    throw new Error("no tiered route without writes");

  /** The speeds a model's own card lists; null for a model no card names. */
  function cardSpeeds(model: string): readonly string[] | null {
    const openAi = model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
    if (Object.hasOwn(OPENAI_CARDS, openAi)) {
      return Object.keys(OPENAI_CARDS[openAi]?.speeds ?? {});
    }
    if (Object.hasOwn(CLAUDE_CARDS, model)) {
      return CLAUDE_CARDS[model]?.fast === undefined ? [] : ["fast"];
    }
    return null;
  }
  const LISTED_SPEEDS = [
    ...new Set(CARD_NAMES.flatMap((m) => cardSpeeds(m) ?? [])),
  ];
  const SPEEDS = [
    "standard",
    ...LISTED_SPEEDS,
    "turbo",
    "unknown",
    "constructor",
  ];
  const GEOS = ["global", "us", "unknown", "eu", "US", "constructor"];

  const cost = (model: string, part: Partial<ProviderUsage>) =>
    priceProviderUsage({ ...nothing, model, ...part }).costUsd;
  // The multiples the cards give, read off the prices themselves.
  const speedMultiples = CARD_NAMES.flatMap((model) =>
    (cardSpeeds(model) ?? []).map((speed) => ({
      speed,
      multiple:
        cost(model, { speed, outputTokens: 1_000_000 }) /
        cost(model, { outputTokens: 1_000_000 }),
    })),
  );
  const dearestSpeed = (speed?: string) =>
    Math.max(
      ...speedMultiples
        .filter((listed) => speed === undefined || listed.speed === speed)
        .map(({ multiple }) => multiple),
    );
  const dearestGeo = Math.max(
    ...CARD_NAMES.map(
      (model) =>
        cost(model, { inferenceGeo: "us", outputTokens: 1_000_000 }) /
        cost(model, { outputTokens: 1_000_000 }),
    ),
  );
  // Inside every card's short prompt.
  const writeMultiples = CARD_NAMES.map((model) => {
    const input = cost(model, { inputTokens: 10_000 });
    return {
      short: cost(model, { cacheCreationInputTokens: 10_000 }) / input,
      long:
        cost(model, {
          cacheCreationInputTokens: 10_000,
          cacheCreation1hInputTokens: 10_000,
        }) / input,
    };
  });
  const dearestWrite = {
    short: Math.max(...writeMultiples.map(({ short }) => short)),
    long: Math.max(...writeMultiples.map(({ long }) => long)),
  };
  /** `expected`, but for the last bits of a product. */
  const same = (amount: number, expected: number) =>
    expect(Math.abs(amount - expected)).toBeLessThanOrEqual(expected * 1e-12);

  const tokens = fc.oneof(
    { weight: 3, arbitrary: fc.integer({ min: 0, max: 100_000 }) },
    {
      weight: 1,
      arbitrary: fc.constantFrom(100_001, 200_000, 200_001, 272_000, 272_001),
    },
    { weight: 1, arbitrary: fc.integer({ min: 0, max: 1_000_000 }) },
  );
  const usageWith = (model: fc.Arbitrary<string>) =>
    fc.record({
      model,
      inputTokens: tokens,
      outputTokens: tokens,
      cacheCreationInputTokens: tokens,
      cacheCreation1hInputTokens: tokens,
      cacheReadInputTokens: tokens,
      speed: fc.constantFrom(...SPEEDS),
      inferenceGeo: fc.constantFrom(...GEOS),
      webSearchRequests: fc.nat(20),
      webFetchRequests: fc.nat(20),
      codeExecutionRequests: fc.nat(20),
      estimated: fc.boolean(),
    });
  const priced = fc.oneof(
    fc.constantFrom(...CARD_NAMES),
    fc.constantFrom(...CARD_NAMES).map((name) => `${name}-2026-04-23`),
    fc.constantFrom(...TIERED_NAMES),
  );
  /** Names no table lists, one of them a property every object has. */
  const UNLISTED = ["litellm-alias", "constructor"];
  const named = fc.oneof(
    priced,
    fc.constantFrom(...JUDGES),
    fc.constantFrom(...CARD_NAMES).map((name) => name.toUpperCase()),
    fc
      .tuple(
        fc.constantFrom("anthropic", "openai", "azure", "gateway", "a/b"),
        fc.constantFrom(...CARD_NAMES, ...TIERED_NAMES),
      )
      .map(([prefix, name]) => `${prefix}/${name}`),
    fc
      .tuple(
        fc.constantFrom("", "openai/", "gateway/"),
        fc.stringMatching(/^[a-z0-9.-]{0,12}$/),
      )
      .map(([prefix, rest]) => `${prefix}${NOTHING_PRICES}${rest}`),
    fc.constantFrom(
      ...UNLISTED,
      "",
      "/",
      "/claude-sonnet-5-5",
      "claude-sonnet-5-5/",
    ),
  );
  /** The name without what is before its first `/`. */
  const bare = (name: string) =>
    name.indexOf("/") > 0 ? name.slice(name.indexOf("/") + 1) : name;
  /** `anthropic/` before a Claude card's name, `openai/` before an OpenAI one's. */
  const cardRoute = (name: string) => {
    const route = name.slice(0, Math.max(0, name.indexOf("/")));
    return (
      (route === "anthropic" && Object.hasOwn(CLAUDE_CARDS, bare(name))) ||
      (route === "openai" && openAiNames(bare(name)))
    );
  };
  /** The call at its route row's rates, as an operator who typed them in pays. */
  const atRouteRow = (usage: ProviderUsage) => {
    const row = Object.hasOwn(ROUTE_ROWS, usage.model)
      ? ROUTE_ROWS[usage.model]
      : undefined;
    if (row === undefined) return undefined;
    const { costUsd } = priceProviderUsage(
      { ...usage, model: NOTHING_PRICES },
      { [NOTHING_PRICES]: { ...row, setAt: "" } as OperatorRates },
    );
    return { costUsd, pricedBy: "table" } as const;
  };
  const call = (model: string, part: Partial<ProviderUsage> = {}) => ({
    ...nothing,
    model,
    ...part,
  });
  const none = {
    inputTokens: 0,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    webSearchRequests: 0,
  };
  const million = {
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
    cacheCreationInputTokens: 1_000_000,
    cacheCreation1hInputTokens: 1_000_000,
    cacheReadInputTokens: 1_000_000,
  };

  test("every name in the route table is priced at its row, the same model on a route the table does not list has no price", () => {
    const part = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
    for (const [model, row] of Object.entries(ROUTE_ROWS)) {
      const { costUsd, pricedBy } = priceProviderUsage(call(model, part));
      expect([model, pricedBy]).toEqual([model, "table"]);
      same(costUsd, row.input + row.output);
    }
    expect(priceProviderUsage(call("azure/gpt-5.2", part))).toEqual({
      costUsd: 15.75,
      pricedBy: "table",
    });
    expect(priceProviderUsage(call("gateway/gpt-5.2", part))).toEqual(UNPRICED);
  });

  test("a call nothing prices has no amount, a priced one pays no less for more tokens, and a settlement is the dearer of two priced models or has none", () => {
    // Mostly one part grown at a time, so another's drop shows.
    const grow = (most: number) =>
      fc.oneof({ weight: 2, arbitrary: fc.constant(0) }, fc.nat(most));
    const more = fc.record({
      inputTokens: grow(300_000),
      outputTokens: grow(300_000),
      cacheCreationInputTokens: grow(300_000),
      cacheCreation1hInputTokens: grow(300_000),
      cacheReadInputTokens: grow(300_000),
      webSearchRequests: grow(5),
    });
    const unknownModel = `${NOTHING_PRICES}model`;
    assertProperty(
      fc.property(
        usageWith(named),
        more,
        fc.option(named, { nil: null }),
        (usage, added, asked) => {
          const answered = priceProviderUsage(usage);
          expect(Number.isFinite(answered.costUsd)).toBe(true);
          expect(answered.costUsd).toBeGreaterThanOrEqual(0);
          if (answered.pricedBy === "unknown")
            expect(answered).toEqual(UNPRICED);
          if (
            bare(usage.model).startsWith(NOTHING_PRICES) ||
            UNLISTED.includes(usage.model)
          ) {
            expect(answered).toEqual(UNPRICED);
          }
          // A route never borrows another's rates: a card's own route is
          // priced as the card, a name in the route table at its row's rates.
          if (
            usage.model.indexOf("/") > 0 &&
            !TIERED_NAMES.includes(usage.model)
          ) {
            expect([usage.model, answered]).toEqual([
              usage.model,
              cardRoute(usage.model)
                ? priceProviderUsage({ ...usage, model: bare(usage.model) })
                : (atRouteRow(usage) ?? UNPRICED),
            ]);
          }

          const grown = priceProviderUsage({
            ...usage,
            inputTokens: usage.inputTokens + added.inputTokens,
            outputTokens: usage.outputTokens + added.outputTokens,
            cacheCreationInputTokens:
              usage.cacheCreationInputTokens + added.cacheCreationInputTokens,
            cacheCreation1hInputTokens:
              usage.cacheCreation1hInputTokens +
              added.cacheCreation1hInputTokens,
            cacheReadInputTokens:
              usage.cacheReadInputTokens + added.cacheReadInputTokens,
            webSearchRequests:
              usage.webSearchRequests + added.webSearchRequests,
          });
          // More of a call is priced by what priced less of it, never lower.
          if (grown.pricedBy !== "unknown") {
            expect(answered.pricedBy).toBe(grown.pricedBy);
            expect(grown.costUsd).toBeGreaterThanOrEqual(answered.costUsd);
          }

          const other =
            asked === null
              ? answered
              : priceProviderUsage({ ...usage, model: asked });
          expect(priceSettledUsage(usage, asked, "public")).toEqual(
            asked === null || asked === usage.model
              ? answered
              : answered.pricedBy === "unknown" || other.pricedBy === "unknown"
                ? UNPRICED
                : other.costUsd > answered.costUsd
                  ? other
                  : answered,
          );
          // Inside the operator's network, whichever name is priced.
          const priced = [answered, other].filter(
            ({ pricedBy }) => pricedBy !== "unknown",
          );
          expect(priceSettledUsage(usage, asked, "private")).toEqual(
            priced.length === 0
              ? { costUsd: 0, pricedBy: "unmetered" }
              : priced.length === 2 && other.costUsd > answered.costUsd
                ? other
                : (priced[0] as (typeof priced)[number]),
          );

          const judged = priceJudgmentUsage(usage);
          if (judged.pricedBy === "unknown") expect(judged).toEqual(UNPRICED);
          if (!JUDGES.has(usage.model)) expect(judged).toEqual(UNPRICED);
        },
      ),
      {
        runs: 300,
        examples: [
          [
            call("litellm-alias", {
              ...million,
              speed: "fast",
              inferenceGeo: "us",
              webSearchRequests: 10,
            }),
            none,
            null,
          ],
          [call("constructor"), none, "constructor"],
          [
            call(unknownModel, { ...million, webSearchRequests: 3 }),
            none,
            null,
          ],
          [
            call("claude-sonnet-5", million),
            { ...none, ...million },
            "gpt-6-luna",
          ],
          [
            call(TIERED_ONLY, { outputTokens: 1_000_000 }),
            none,
            "claude-sonnet-5",
          ],
          [call(TIERED_ONLY, { outputTokens: 1_000_000 }), none, unknownModel],
          [
            call("github_copilot/gpt-5.5", { outputTokens: 1_000_000 }),
            none,
            null,
          ],
          [call("azure/gpt-5.2", million), none, null],
          [
            call("anthropic/claude-sonnet-5", { outputTokens: 1_000_000 }),
            none,
            "claude-sonnet-5",
          ],
          [
            call(unknownModel, { outputTokens: 1_000_000 }),
            none,
            "claude-sonnet-5",
          ],
          [
            call("claude-sonnet-5", { inputTokens: 300_000 }),
            none,
            "gpt-5.4-mini",
          ],
          [
            call("gpt-5.5", { inputTokens: 270_000 }),
            { ...none, inputTokens: 3_000 },
            null,
          ],
          [
            call("claude-haiku-5-5", { inputTokens: 100_000 }),
            { ...none, inputTokens: 1 },
            null,
          ],
          [
            call("claude-sonnet-4-5", { inputTokens: 200_000 }),
            { ...none, cacheReadInputTokens: 1 },
            null,
          ],
        ],
      },
    );
  });

  test("a speed, geo or cache write a card does not list pays exactly the dearest multiple the cards give it", () => {
    assertProperty(
      fc.property(usageWith(priced), (usage) => {
        const at = (speed: string, inferenceGeo: string) =>
          priceProviderUsage({
            ...usage,
            webSearchRequests: 0,
            speed,
            inferenceGeo,
          });
        const standard = at("standard", "global");
        const fast = at(usage.speed, "global");
        const geo = at("standard", usage.inferenceGeo);
        // Neither a speed nor a geo decides whether a call is priced.
        expect([fast.pricedBy, geo.pricedBy]).toEqual([
          standard.pricedBy,
          standard.pricedBy,
        ]);
        if (standard.pricedBy === "unknown") return;

        // A speed its card does not list: the dearest any card gives it, or
        // the dearest of all for one no card lists. A model no card names
        // may be any provider's.
        const own = cardSpeeds(usage.model);
        if (usage.speed !== "standard" && !(own ?? []).includes(usage.speed)) {
          const multiple =
            own === null && LISTED_SPEEDS.includes(usage.speed)
              ? dearestSpeed(usage.speed)
              : dearestSpeed();
          same(fast.costUsd, standard.costUsd * multiple);
        }

        // A geo no table lists pays what US-only inference does, which for a
        // model no card names is the dearest any card gives it.
        const us = at("standard", "us");
        if (own === null) same(us.costUsd, standard.costUsd * dearestGeo);
        else expect(us.costUsd).toBeGreaterThanOrEqual(standard.costUsd);
        if (usage.inferenceGeo !== "global" && usage.inferenceGeo !== "us") {
          same(geo.costUsd, us.costUsd);
        }

        // A cache write a route's page does not price, at the dearer
        // provider's multiple of the input.
        const written = Math.max(1, usage.cacheCreationInputTokens % 100_000);
        const tier = tieredRatesFor(usage.model, written);
        if (
          own === null &&
          tier !== undefined &&
          tier.cacheWrite === undefined &&
          tier.cacheWriteLong === undefined &&
          (tier.cacheRead ?? 0) <= tier.input
        ) {
          const input = cost(usage.model, { inputTokens: written });
          same(
            cost(usage.model, { cacheCreationInputTokens: written }),
            input * dearestWrite.short,
          );
          same(
            cost(usage.model, {
              cacheCreationInputTokens: written,
              cacheCreation1hInputTokens: written,
            }),
            input * dearestWrite.long,
          );
        }
      }),
      {
        runs: 300,
        examples: [
          ...(
            [
              ["claude-sonnet-5", "fast"],
              ["claude-opus-5", "turbo"],
              ["claude-opus-5", "unknown"],
              ["claude-fable-5-2", "turbo"],
              ["gpt-5.5", "ultrafast"],
              ["gpt-5.5", "constructor"],
              ["gpt-5.4-nano", "fast"],
              [TIERED_ONLY, "fast"],
              [TIERED_ONLY, "ultrafast"],
              [TIERED_ONLY, "turbo"],
            ] as const
          ).map(
            ([model, speed]) =>
              [call(model, { speed, outputTokens: 1_000_000 })] as [
                ProviderUsage,
              ],
          ),
          [call("claude-haiku-5-5", { speed: "turbo", inputTokens: 200_000 })],
          ...["unknown", "eu", "US", "constructor"].map(
            (inferenceGeo) =>
              [
                call("claude-sonnet-5", {
                  inferenceGeo,
                  outputTokens: 1_000_000,
                }),
              ] as [ProviderUsage],
          ),
          [
            call(TIERED_ONLY, {
              inferenceGeo: "unknown",
              cacheCreationInputTokens: 1_000_000,
            }),
          ],
        ],
      },
    );
  });
});

describe("a settlement by the network of its connection", () => {
  // A million input and a hundred thousand output tokens: $2 + $1 on
  // claude-sonnet-5, $5 + $2.50 on claude-opus-5.
  const call = (model: string): ProviderUsage => ({
    ...nothing,
    model,
    inputTokens: 1_000_000,
    outputTokens: 100_000,
  });
  const MODEL_NOTHING_PRICES = "qwen3-coder-nothing-prices";

  test("inside the operator's network, a priced model is charged its price", () => {
    expect(
      priceSettledUsage(call("claude-sonnet-5"), "claude-sonnet-5", "private"),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("inside the operator's network, an alias in the request is charged as the priced model that answered", () => {
    expect(
      priceSettledUsage(call("claude-sonnet-5"), "fast", "private"),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("inside the operator's network, an alias in the answer is charged as the priced model asked for", () => {
    expect(
      priceSettledUsage(
        call("sonnet-internal-build7"),
        "claude-sonnet-5",
        "private",
      ),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("two priced names are charged the dearer, on either network and either side", () => {
    for (const network of ["private", "public"] as const) {
      expect(
        priceSettledUsage(call("claude-sonnet-5"), "claude-opus-5", network),
      ).toEqual({ costUsd: 7.5, pricedBy: "table" });
      expect(
        priceSettledUsage(call("claude-opus-5"), "claude-sonnet-5", network),
      ).toEqual({ costUsd: 7.5, pricedBy: "table" });
    }
  });

  test("no priced name costs nothing inside the operator's network and has no price on a public one", () => {
    expect(
      priceSettledUsage(call(MODEL_NOTHING_PRICES), "fast", "private"),
    ).toEqual({ costUsd: 0, pricedBy: "unmetered" });
    expect(
      priceSettledUsage(call(MODEL_NOTHING_PRICES), null, "private"),
    ).toEqual({ costUsd: 0, pricedBy: "unmetered" });
    expect(
      priceSettledUsage(call(MODEL_NOTHING_PRICES), "fast", "public"),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });

  test("on a public endpoint one unpriced name leaves the call without a price", () => {
    expect(
      priceSettledUsage(call("claude-sonnet-5"), "fast", "public"),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
    expect(
      priceSettledUsage(
        call("sonnet-internal-build7"),
        "claude-sonnet-5",
        "public",
      ),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });

  test("a connection that declared billing: none is billed nothing and converted at the list price, or at 0 where none is known", () => {
    for (const network of ["private", "public"] as const) {
      expect(
        chargeSettledUsage(call("claude-sonnet-5"), {
          unmetered: true,
          network,
          requestModel: "claude-sonnet-5",
        }),
      ).toEqual({ costUsd: 0, pricedBy: "unmetered", convertedUsd: 3 });
      expect(
        chargeSettledUsage(call("fast"), {
          unmetered: true,
          network,
          requestModel: "fast",
        }),
      ).toEqual({ costUsd: 0, pricedBy: "unmetered", convertedUsd: 0 });
    }
    expect(
      chargeSettledUsage(call("claude-sonnet-5"), {
        unmetered: false,
        network: "private",
        requestModel: "fast",
      }),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("the same tokens on a connection that declared billing: none convert to more on a dearer model, cache reads and writes included", () => {
    // A million each of plain input, short writes, long writes and reads,
    // at 1, 1.25, 2 and 0.1 times the input price: $2 and $5.
    const converted = (model: string) =>
      chargeSettledUsage(
        {
          ...nothing,
          model,
          inputTokens: 1_000_000,
          cacheCreationInputTokens: 2_000_000,
          cacheCreation1hInputTokens: 1_000_000,
          cacheReadInputTokens: 1_000_000,
        },
        { unmetered: true, network: "private", requestModel: model },
      );
    const cheap = converted("claude-sonnet-5");
    const dear = converted("claude-opus-5");
    expect([cheap.costUsd, dear.costUsd]).toEqual([0, 0]);
    expect(cheap.convertedUsd).toBeCloseTo(8.7, 9);
    expect(dear.convertedUsd).toBeCloseTo(21.75, 9);
  });

  test("a reserve of no price is charged nothing inside the operator's network and stays unpriced on a public one", () => {
    const unpriced = { costUsd: 0, pricedBy: "unknown" } as const;
    const priced = { costUsd: 3, pricedBy: "table" } as const;
    expect(
      chargedOn(unpriced, { unmetered: false, network: "private" }),
    ).toEqual({ costUsd: 0, pricedBy: "unmetered" });
    expect(
      chargedOn(unpriced, { unmetered: false, network: "public" }),
    ).toEqual(unpriced);
    expect(chargedOn(priced, { unmetered: false, network: "private" })).toEqual(
      priced,
    );
    expect(chargedOn(priced, { unmetered: true, network: "public" })).toEqual({
      costUsd: 0,
      pricedBy: "unmetered",
    });
  });
});

describe("a settlement by the operator's own rates", () => {
  // A million input and a hundred thousand output tokens: $3 on
  // claude-sonnet-5; on OWN at $0.50 in and $2 out, $0.70; on DEAR at $10
  // in and $50 out, $15.
  const call = (model: string): ProviderUsage => ({
    ...nothing,
    model,
    inputTokens: 1_000_000,
    outputTokens: 100_000,
  });
  const SET_AT = "2026-12-15T10:00:00.000Z";
  const OWN = "qwen3-coder-own-rates";
  const DEAR = "qwen3-coder-dear-rates";
  const UNNAMED = "qwen3-coder-nothing-prices";
  const rates = storedModelRates({
    [OWN]: {
      billing: "per_token",
      rates: { input: "0.5", output: "2" },
      changed_by: "u-1",
      changed_at: SET_AT,
    },
    [DEAR]: {
      billing: "per_token",
      rates: { input: "10", output: "50" },
      changed_by: "u-1",
      changed_at: SET_AT,
    },
  });
  const byOwn = {
    costUsd: 0.7,
    pricedBy: "admin",
    ratesSetAt: SET_AT,
  } as const;

  test("a model only the operator prices settles at its rates, on either network", () => {
    for (const network of ["public", "private"] as const) {
      expect(priceSettledUsage(call(OWN), OWN, network, rates)).toEqual(byOwn);
    }
  });

  test("an answer naming a model nothing prices settles at the rates of the model asked for", () => {
    for (const network of ["public", "private"] as const) {
      expect(priceSettledUsage(call(UNNAMED), OWN, network, rates)).toEqual(
        byOwn,
      );
    }
  });

  test("a model only a table prices settles at the table, whatever rates the connection holds", () => {
    expect(
      priceSettledUsage(
        call("claude-sonnet-5"),
        "claude-sonnet-5",
        "public",
        rates,
      ),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("rates dearer than the table's for the answer's model: the rates", () => {
    expect(
      priceSettledUsage(call("claude-sonnet-5"), DEAR, "public", rates),
    ).toEqual({ costUsd: 15, pricedBy: "admin", ratesSetAt: SET_AT });
  });

  test("a table dearer than the rates for the model asked: the table", () => {
    expect(
      priceSettledUsage(call("claude-sonnet-5"), OWN, "public", rates),
    ).toEqual({ costUsd: 3, pricedBy: "table" });
  });

  test("inside the operator's network a model nothing priced cost nothing, and with rates costs them", () => {
    expect(priceSettledUsage(call(OWN), OWN, "private")).toEqual({
      costUsd: 0,
      pricedBy: "unmetered",
    });
    expect(priceSettledUsage(call(OWN), OWN, "private", rates)).toEqual(byOwn);
  });

  test("on a public endpoint a model neither a table nor the operator prices still has no price", () => {
    expect(priceSettledUsage(call(UNNAMED), UNNAMED, "public", rates)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
    expect(priceSettledUsage(call(UNNAMED), null, "public", rates)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
  });

  test("a connection that declared billing: none is billed nothing for a model with rates and converted at them", () => {
    expect(
      chargeSettledUsage(call(OWN), {
        unmetered: true,
        network: "private",
        requestModel: OWN,
        rates,
      }),
    ).toEqual({ costUsd: 0, pricedBy: "unmetered", convertedUsd: 0.7 });
  });

  test("a call the rates priced records them with when they were set; one the table won records the table", () => {
    expect(priceVersionOf(byOwn)).toBe("admin@2026-12-15T10:00:00.000Z");
    expect(
      priceVersionOf(
        priceSettledUsage(call("claude-sonnet-5"), OWN, "public", rates),
      ),
    ).toBe(PRICE_VERSION);
  });

  test("the tables' version is a digest of every table and multiple, so any rate moves it", () => {
    const digest = new Bun.CryptoHasher("sha256")
      .update(
        JSON.stringify([
          CLAUDE_CARDS,
          CLAUDE_CACHE_WRITE_5M,
          CLAUDE_CACHE_WRITE_1H,
          CLAUDE_GEO_PERCENT,
          WEB_SEARCH_MICRO_USD,
          OPENAI_CARDS,
          OPENAI_CACHE_WRITE_30M,
          OPENAI_CACHE_WRITE_12H,
          TIERED_CARDS,
          ROUTE_ROWS,
          JUDGE_MODEL_PRICES,
        ]),
      )
      .digest("hex");
    expect(PRICE_VERSION).toBe(`tables@${digest.slice(0, 12)}`);
  });

  test("a cache part left out is charged from input: a read at input, a write at 1.25 and 2.5 times it", () => {
    const cached = {
      ...nothing,
      model: OWN,
      cacheCreationInputTokens: 2_000_000,
      cacheCreation1hInputTokens: 1_000_000,
      cacheReadInputTokens: 1_000_000,
    };
    const one = (given: Record<string, string>) =>
      storedModelRates({
        [OWN]: {
          billing: "per_token",
          rates: { input: "1", output: "2", ...given },
          changed_at: SET_AT,
        },
      });
    // 1M short writes at 1.25, 1M long at 2.5, 1M reads at 1.
    expect(priceProviderUsage(cached, one({})).costUsd).toBeCloseTo(4.75, 9);
    // Given parts are taken, a long write never below a short one: 3 + 3 + 0.1.
    expect(
      priceProviderUsage(
        cached,
        one({ cache_read: "0.1", cache_write: "3", cache_write_long: "0.5" }),
      ).costUsd,
    ).toBeCloseTo(6.1, 9);
  });

  describe("a cache part given below the floor the changelog names", () => {
    const given = (parts: Record<string, string>) =>
      storedModelRates({
        [OWN]: {
          billing: "per_token",
          rates: { input: "1", output: "2", ...parts },
          changed_at: SET_AT,
        },
      });
    const writes = (short: number, long: number): ProviderUsage => ({
      ...nothing,
      model: OWN,
      cacheCreationInputTokens: short + long,
      cacheCreation1hInputTokens: long,
    });

    test("a cache_write given below input is charged at input: 1M short writes at $1, not $0.20", () => {
      expect(
        priceProviderUsage(writes(1_000_000, 0), given({ cache_write: "0.2" }))
          .costUsd,
      ).toBeCloseTo(1, 9);
    });

    test("a cache_write_long given below cache_read is charged at cache_read: 1M long writes at $4, not $0.50", () => {
      expect(
        priceProviderUsage(
          writes(0, 1_000_000),
          given({ cache_read: "4", cache_write_long: "0.5" }),
        ).costUsd,
      ).toBeCloseTo(4, 9);
    });
  });

  test("on a public endpoint an answer named by rates does not price a call whose asked-for model has none: no price", () => {
    expect(priceSettledUsage(call(OWN), UNNAMED, "public", rates)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
  });

  test("an answer named constructor is a model no rates name, never a number from the object's prototype", () => {
    expect(
      priceSettledUsage(call("constructor"), OWN, "public", rates),
    ).toEqual(byOwn);
    expect(
      priceSettledUsage(call("constructor"), "constructor", "public", rates),
    ).toEqual({ costUsd: 0, pricedBy: "unknown" });
  });

  describe("a gateway's name for a model, rates on that exact name", () => {
    // Each name holds the same rates as OWN: $0.70 on this call.
    const named = (model: string) =>
      storedModelRates({
        [model]: {
          billing: "per_token",
          rates: { input: "0.5", output: "2" },
          changed_at: SET_AT,
        },
      });
    const settled = (asked: string, answered: string) =>
      priceSettledUsage(call(answered), asked, "public", named(asked));
    const TABLE = { costUsd: 3, pricedBy: "table" } as const;

    test("openrouter/anthropic/claude-sonnet-5, which no table prices: the rates, else the table the answer names", () => {
      const asked = "openrouter/anthropic/claude-sonnet-5";
      expect(settled(asked, asked)).toEqual(byOwn);
      expect(settled(asked, "anthropic/claude-sonnet-5")).toEqual(TABLE);
      expect(settled(asked, "claude-sonnet-5")).toEqual(TABLE);
    });

    test("openrouter/anthropic/claude-fable-5.2, which nothing prices: unknown without the rates, the rates whatever the answer is named", () => {
      const asked = "openrouter/anthropic/claude-fable-5.2";
      expect(priceSettledUsage(call(asked), asked, "public")).toEqual({
        costUsd: 0,
        pricedBy: "unknown",
      });
      expect(settled(asked, asked)).toEqual(byOwn);
      expect(settled(asked, "anthropic/claude-fable-5.2")).toEqual(byOwn);
      expect(settled(asked, "claude-sonnet-5")).toEqual(TABLE);
    });

    test("snowflake/claude-opus-5-5, a card's name on another route: the rates may be set for it, and price it whatever the answer is named", () => {
      const asked = "snowflake/claude-opus-5-5";
      expect(priceSettledUsage(call(asked), asked, "public")).toEqual({
        costUsd: 0,
        pricedBy: "unknown",
      });
      expect(settled(asked, asked)).toEqual(byOwn);
      expect(settled(asked, "claude-3-5-haiku")).toEqual(byOwn);
    });

    test("a name that differs from a table's only by case or a leading space is another name: its rates, the table when the answer names the table's", () => {
      for (const asked of ["Claude-Sonnet-5", " claude-sonnet-5"]) {
        expect(settled(asked, asked)).toEqual(byOwn);
        expect(settled(asked, "claude-sonnet-5")).toEqual(TABLE);
        expect(priceSettledUsage(call(asked), asked, "public")).toEqual({
          costUsd: 0,
          pricedBy: "unknown",
        });
      }
    });
  });

  test("a stored entry gives its rates, whether the model is billed or not, when they parse", () => {
    expect(
      Object.keys(
        storedModelRates({
          kept: {
            billing: "per_token",
            rates: { input: "1", output: "1" },
            changed_at: SET_AT,
          },
          none: {
            billing: "none",
            rates: { input: "1", output: "1" },
            changed_at: SET_AT,
          },
          bare: { billing: "per_token", changed_at: SET_AT },
          negative: {
            billing: "per_token",
            rates: { input: "-1", output: "1" },
            changed_at: SET_AT,
          },
        }),
      ),
    ).toEqual(["kept", "none"]);
    expect(storedModelRates(null)).toEqual({});
  });
});
