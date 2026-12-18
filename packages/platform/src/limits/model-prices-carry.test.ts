import { describe, expect, test } from "bun:test";
import {
  type ProviderUsage,
  priceProviderUsage,
  snapshotCarryFor,
  snapshotPromptTiers,
  storedModelRates,
} from "./model-prices.ts";
import { LITELLM_TOKEN_RATES } from "./model-prices-litellm.gen.ts";
import { liteLlmPrices } from "./model-prices-litellm.ts";

// Rows as the snapshot spells them: input, output, cache read, cache write,
// long-lived cache write, then a tier's start and its five. 0: not priced.
const { ratesFor: lookup } = liteLlmPrices(
  [
    ["acme/flat-1", 2, 8, 0.2],
    ["acme/flat-2", 3, 6, 0.3],
    ["acme/odd-1", 0.2659574468, 1.0638297872],
    ["acme/tiered-1", 1, 4, 0.1, 0, 0, 200000, 2, 8, 0.2],
    // The name past its prefix is a Claude card: the table prices it.
    ["azure/claude-sonnet-5", 9, 9, 0, 0, 0, 1000, 18, 18],
    ["claude-sonnet-5", 9, 9],
  ],
  [],
);

// The rates as plain strings, to compare with literals.
const plan = (...args: Parameters<typeof snapshotCarryFor>) =>
  snapshotCarryFor(...args) as {
    rates: Record<string, unknown>;
    notCarried: string[];
  };

const none = new Set<string>();
const noAnswers = new Map<string, readonly string[]>();
const on = (models: string[], set = none) => ({ models, set });

// The snapshot leaves both writes to be filled (1.25x and 2.5x input), and
// the operator's rates fill them the same: they are not spelled out.
const FLAT_1 = { input: "2", output: "8", cache_read: "0.2" };

describe("what migrate carries of the LiteLLM snapshot into a connection's operator rates", () => {
  test("a listed model the snapshot prices, every part filled", () => {
    expect(plan(on(["acme/flat-1"]), noAnswers, lookup)).toEqual({
      rates: { "acme/flat-1": FLAT_1 },
      notCarried: [],
    });
  });

  test("a part past six decimals is rounded up to the micro-dollar, never down, and the parts filled from it are spelled out", () => {
    expect(plan(on(["acme/odd-1"]), noAnswers, lookup).rates).toEqual({
      "acme/odd-1": {
        input: "0.265958",
        output: "1.06383",
        cache_read: "0.265958",
        cache_write: "0.332447",
        cache_write_long: "0.664894",
      },
    });
  });

  test("a model priced by prompt length is left out and named", () => {
    expect(plan(on(["acme/tiered-1"]), noAnswers, lookup)).toEqual({
      rates: {},
      notCarried: ["acme/tiered-1"],
    });
    expect(snapshotPromptTiers("acme/tiered-1", lookup)).toBe(true);
    expect(snapshotPromptTiers("acme/flat-1", lookup)).toBe(false);
    // Its tiers do not count: without the snapshot the table prices it.
    expect(snapshotPromptTiers("azure/claude-sonnet-5", lookup)).toBe(false);
  });

  test("a model the operator set, one nothing prices and one a table names, with or without a prefix, are left as they are", () => {
    expect(
      plan(
        on(
          [
            "acme/flat-1",
            "acme/flat-2",
            "nothing-prices-it",
            "claude-sonnet-5",
            "azure/claude-sonnet-5",
          ],
          new Set(["acme/flat-1"]),
        ),
        noAnswers,
        lookup,
      ).rates,
    ).toEqual({
      "acme/flat-2": { input: "3", output: "6", cache_read: "0.3" },
    });
  });

  test("nothing on a connection that charges nothing", () => {
    expect(
      plan({ ...on(["acme/flat-1"]), billing: "none" }, noAnswers, lookup),
    ).toEqual({ rates: {}, notCarried: [] });
  });

  test("a listed name calls asked for by an alias takes the dearest part of what the answers' names cost", () => {
    const answered = new Map([
      ["relay-alias", ["acme/flat-1", "acme/flat-2", "nothing-prices-it"]],
      ["tiered-alias", ["acme/flat-1", "acme/tiered-1"]],
      ["unknown-alias", ["nothing-prices-it"]],
      ["unlisted-alias", ["acme/flat-1"]],
      // A table prices the answer, or the name asked for: not the snapshot's.
      ["table-answered", ["claude-sonnet-5", "azure/claude-sonnet-5"]],
      ["claude-sonnet-5", ["acme/flat-1"]],
    ]);
    expect(
      plan(
        on([
          "relay-alias",
          "tiered-alias",
          "unknown-alias",
          "table-answered",
          "claude-sonnet-5",
        ]),
        answered,
        lookup,
      ),
    ).toEqual({
      // flat-2's input and cache read, flat-1's output.
      rates: { "relay-alias": { input: "3", output: "8", cache_read: "0.3" } },
      notCarried: ["tiered-alias"],
    });
  });

  test("a name the snapshot prices itself takes its own rates, not its answers'", () => {
    expect(
      plan(
        on(["acme/flat-1"]),
        new Map([["acme/flat-1", ["acme/flat-2"]]]),
        lookup,
      ).rates,
    ).toEqual({ "acme/flat-1": FLAT_1 });
  });
});

describe("a model carried from the release's own snapshot", () => {
  // Every token kind, so every rate part counts.
  const call = (model: string): ProviderUsage => ({
    model,
    inputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheCreationInputTokens: 200_000,
    cacheCreation1hInputTokens: 50_000,
    cacheReadInputTokens: 300_000,
    speed: "standard",
    inferenceGeo: "global",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: false,
  });

  test("costs what the snapshot charged, to the micro-dollar a rate rounded up by", () => {
    let same = 0;
    let rounded = 0;
    for (const [model, ...numbers] of LITELLM_TOKEN_RATES) {
      const rates = snapshotCarryFor(on([model]), noAnswers).rates[model];
      if (rates === undefined) continue;
      const snapshot = priceProviderUsage(call(model));
      const carried = priceProviderUsage(
        call(model),
        storedModelRates({
          [model]: { billing: "per_token", rates, changed_at: "t" },
        }),
      );
      expect(snapshot.pricedBy).toBe("litellm");
      expect(carried.pricedBy).toBe("admin");
      const micro = numbers.map((rate) => rate * 1e6);
      if (micro.every((rate) => Math.abs(rate - Math.round(rate)) < 1e-6)) {
        expect(carried.costUsd).toBe(snapshot.costUsd);
        same += 1;
      } else {
        // 1.65M tokens, each part at most a micro-dollar per Mtok dearer.
        expect(carried.costUsd).toBeGreaterThanOrEqual(snapshot.costUsd);
        expect(carried.costUsd - snapshot.costUsd).toBeLessThan(2e-6);
        rounded += 1;
      }
    }
    expect(same).toBeGreaterThan(3000);
    expect(rounded).toBeLessThan(30);
  });
});
