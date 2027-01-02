import { describe, expect, setSystemTime, test } from "bun:test";
import type { ModelPrice } from "@werft-ai/contracts";
import { listModelPrices } from "./model-price-list.ts";
import { priceProviderUsage } from "./model-prices.ts";

const rows = listModelPrices();
const row = (model: string) => rows.find((each) => each.model === model);

describe("listModelPrices", () => {
  const call = {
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
  // 1000 tokens of one part each, short enough for every standard rate.
  const PARTS = [
    ["input", { inputTokens: 1000 }],
    ["output", { outputTokens: 1000 }],
    ["cache_read", { cacheReadInputTokens: 1000 }],
    ["cache_write", { cacheCreationInputTokens: 1000 }],
    [
      "cache_write_long",
      { cacheCreationInputTokens: 1000, cacheCreation1hInputTokens: 1000 },
    ],
  ] as const;
  const offRates = (
    listed: readonly ModelPrice[],
    book?: Parameters<typeof priceProviderUsage>[1],
  ) =>
    listed.flatMap((price) =>
      PARTS.filter(([part, tokens]) => {
        const rate = price[part];
        if (rate === null) return false;
        const charged = priceProviderUsage(
          { ...call, ...tokens, model: price.model },
          book,
        ).costUsd;
        return Math.abs(charged - rate / 1000) > 1e-9;
      }).map(([part]) => `${price.model} ${part}`),
    );

  test("every listed part is what a call of that model is charged", () => {
    expect(offRates(rows)).toEqual([]);
    expect(new Set(rows.map(({ model }) => model)).size).toBe(rows.length);
  });

  test("an operator's parts are listed as they are charged", () => {
    const book = {
      "werft-test-model": {
        input: 3,
        output: 6,
        cacheWrite: 0,
        cacheWriteLong: 0,
        setAt: "",
      },
    };
    const [own] = listModelPrices([{ connection: "relay", rates: book }]);
    expect(own).toMatchObject({ cache_read: null, cache_write: 3 });
    expect(offRates([own as ModelPrice], book)).toEqual([]);
  });

  test("an operator's rates under a name that reaches another model price nothing, and are not listed", () => {
    const own = { input: 3, output: 6, setAt: "" };
    expect(
      listModelPrices([
        { connection: "relay", rates: { "werft-test-model[1m]": own } },
      ]),
    ).toEqual(rows);
  });

  test("a Claude card lists its cache writes, speed and region multiples", () => {
    expect(row("claude-opus-5-5")).toEqual({
      model: "claude-opus-5-5",
      input: 4,
      output: 20,
      cache_read: 0.2,
      cache_write: 5,
      cache_write_long: 8,
      long_context: [],
      speeds: { fast: 2 },
      us_multiplier: 1.1,
      max_prompt_tokens: null,
      operator_connection: null,
    });
    expect(row("claude-opus-4-1")).toMatchObject({
      us_multiplier: null,
      max_prompt_tokens: 200_000,
    });
  });

  test("a longer prompt's rates come with the row", () => {
    expect(row("gpt-5.5")?.long_context).toMatchObject([
      { above_tokens: 272_000, inclusive: false },
    ]);
    expect(row("anthropic.claude-haiku-5-5")?.long_context).toEqual([
      {
        above_tokens: 100_000,
        inclusive: false,
        input: 0.55,
        output: 2.75,
        cache_read: 0.055,
        cache_write: 0.6875,
        cache_write_long: 1.1,
      },
    ]);
  });

  test("an operator's rates for a model a table has since named are left out", () => {
    const own = { input: 1, output: 1, setAt: "" };
    const listed = listModelPrices([
      {
        connection: "relay",
        rates: {
          "claude-opus-5-5": own,
          "anthropic/claude-opus-5-5": own,
          "zerogpu/gpt-5.6-luna": own,
          "gpt-5.5": own,
          "anthropic.claude-haiku-5-5": own,
        },
      },
    ]);
    expect(listed).toEqual(rows);
  });

  test("a tiered card past its last day is not listed", () => {
    const listed = () =>
      listModelPrices().some(({ model }) => model === "gpt-6.3-astra-law");
    try {
      setSystemTime(new Date("2027-03-31T12:00:00Z"));
      expect(listed()).toBe(true);
      setSystemTime(new Date("2027-04-01T00:00:00Z"));
      expect(listed()).toBe(false);
    } finally {
      setSystemTime();
    }
  });

  test("a part a route page has no rate for is null", () => {
    expect(row("zerogpu/gpt-5.6-luna")).toMatchObject({
      input: 0.2,
      cache_read: 0.2,
      cache_write: null,
      cache_write_long: null,
    });
  });
});
