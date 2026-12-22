import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { modelBillingRefusal, priceProviderUsage } from "./model-prices.ts";
import { BEDROCK_ROWS } from "./model-prices-bedrock.ts";
import {
  CLAUDE_CACHE_WRITE_1H,
  CLAUDE_CACHE_WRITE_5M,
  CLAUDE_CARDS,
} from "./model-prices-claude.ts";
import { ROUTE_ROWS } from "./model-prices-route.ts";
import { TIERED_CARDS } from "./model-prices-tiered.ts";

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

const names = Object.keys(BEDROCK_ROWS);
const row = (name: string) => {
  const found = BEDROCK_ROWS[name];
  if (found === undefined) throw new Error(`no row for ${name}`);
  return found;
};

describe("the Bedrock rows as read from the AWS price list on 2026-12-22", () => {
  test("have every row at the rates of the confirmed csv", () => {
    const part = (rate: number | undefined) =>
      rate === undefined ? "" : String(rate);
    const actual = Object.entries(BEDROCK_ROWS).map(([name, found]) =>
      [
        name,
        found.input,
        found.output,
        part(found.cacheRead),
        part(found.cacheWrite),
        part(found.cacheWriteLong),
        found.checked,
      ].join(","),
    );
    const expected = readFileSync(
      join(import.meta.dir, "model-prices-bedrock.expected.csv"),
      "utf8",
    )
      .trim()
      .split("\n")
      .slice(1);
    expect(expected.length).toBe(169);
    expect(actual.sort()).toEqual(expected.sort());
  });

  test("each row cites the list of its route and the day it was read", () => {
    for (const name of names) {
      const { source, checked } = row(name);
      expect(checked).toBe("2026-12-22");
      expect(source).toHaveLength(1);
      const url = source[0] ?? "";
      const own = name.includes("us-gov")
        ? "/us-gov-west-1/index.json"
        : name.startsWith("bedrock/claude_platform/")
          ? "/about-claude/pricing"
          : "/us-east-1/index.json";
      expect([name, url.endsWith(own)]).toEqual([name, true]);
    }
  });

  test("keep a name in one table only and never repeat a name another table prices", () => {
    for (const name of names) {
      expect([
        name,
        Object.hasOwn(TIERED_CARDS, name),
        Object.hasOwn(CLAUDE_CARDS, name),
      ]).toEqual([name, false, false]);
    }
  });

  test("price a route above the Global one by the page's tenth, and GovCloud by its fifth", () => {
    // The page's rates are read apart per route; they must still stand in
    // that relation, so a typo in one part of one row shows here.
    const same = (
      a: number | undefined,
      b: number | undefined,
      tenth: number,
    ) =>
      a === undefined || b === undefined
        ? a === b
        : Math.round(a * tenth * 1e6) === Math.round(b * 100 * 1e6);
    let compared = 0;
    for (const name of names) {
      const global = name.startsWith("global.anthropic.");
      if (!global) continue;
      const stem = name.slice("global.".length);
      for (const [prefix, percent] of [
        ["us.", 110],
        ["eu.", 110],
        ["", 110],
        ["us-gov.", 120],
      ] as const) {
        const other = BEDROCK_ROWS[`${prefix}${stem}`];
        if (other === undefined) continue;
        const base = row(name);
        compared += 1;
        for (const key of [
          "input",
          "output",
          "cacheRead",
          "cacheWrite",
          "cacheWriteLong",
        ] as const) {
          expect([
            name,
            prefix,
            key,
            same(base[key], other[key], percent),
          ]).toEqual([name, prefix, key, true]);
        }
      }
    }
    expect(compared).toBeGreaterThan(20);
  });

  test("a Claude Platform on AWS row is the Claude table's standard rate for the model", () => {
    const platform = names.filter((n) =>
      n.startsWith("bedrock/claude_platform/"),
    );
    expect(platform).toHaveLength(15);
    for (const name of platform) {
      const id = name.slice("bedrock/claude_platform/".length);
      const card = CLAUDE_CARDS[id];
      expect(card).toBeDefined();
      const {
        inputUsdPerMtok: input,
        outputUsdPerMtok: output,
        cacheReadUsdPerMtok,
      } = card?.standard ?? {
        inputUsdPerMtok: 0,
        outputUsdPerMtok: 0,
        cacheReadUsdPerMtok: 0,
      };
      expect(row(name)).toMatchObject({
        input,
        output,
        cacheRead: cacheReadUsdPerMtok,
        cacheWrite: input * CLAUDE_CACHE_WRITE_5M,
        cacheWriteLong: input * CLAUDE_CACHE_WRITE_1H,
      });
    }
  });
});

describe("a call on a Bedrock name", () => {
  test("is priced from its row: the In-Region route above the Global one", () => {
    const call = {
      ...nothing,
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
    };
    const cost = (model: string) => priceProviderUsage({ ...call, model });
    // Opus 5: $5 in, $25 out Global; $5.50 and $27.50 In-Region.
    expect(cost("global.anthropic.claude-opus-5")).toEqual({
      costUsd: 30,
      pricedBy: "table",
    });
    for (const model of [
      "us.anthropic.claude-opus-5",
      "eu.anthropic.claude-opus-5",
      "apac.anthropic.claude-opus-5",
      "anthropic.claude-opus-5",
      "bedrock_mantle/anthropic.claude-opus-5",
    ]) {
      expect([model, cost(model)]).toEqual([
        model,
        { costUsd: 33, pricedBy: "table" },
      ]);
    }
    // GovCloud: $6 in, $30 out.
    expect(cost("us-gov.anthropic.claude-opus-5")).toEqual({
      costUsd: 36,
      pricedBy: "table",
    });
  });

  test("takes no operator rates, as its model has a price", () => {
    for (const model of [
      "us.anthropic.claude-opus-5",
      "bedrock/claude_platform/claude-sonnet-5",
    ]) {
      expect([
        model,
        modelBillingRefusal(model, "per_token", "public", true),
      ]).toEqual([
        model,
        "rates are refused for a model the price tables price",
      ]);
    }
  });

  test("stays unknown where the list or the page gives no rate", () => {
    for (const model of [
      // The list has no row for Claude Opus 4 and Sonnet 4, nor GovCloud's Haiku 4.5.
      "us.anthropic.claude-opus-4-20250514-v1:0",
      "global.anthropic.claude-sonnet-4-20250514-v1:0",
      "bedrock/us-gov-west-1/anthropic.claude-haiku-4-5-20251001-v1:0",
      // Bedrock's page names no tier past 200K for the model.
      "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      // No Global route for a model the list prices In-Region only.
      "global.anthropic.claude-opus-4-1-20250805-v1:0",
      // A gateway's prefix and a changed case are no route's own.
      "bedrock/us.anthropic.claude-opus-5",
      "US.anthropic.claude-opus-5",
    ]) {
      expect([
        model,
        Object.hasOwn(ROUTE_ROWS, model),
        priceProviderUsage({ ...nothing, model, inputTokens: 1_000_000 }),
      ]).toEqual([model, false, { costUsd: 0, pricedBy: "unknown" }]);
    }
  });
});
