import { describe, expect, test } from "bun:test";
import {
  hasListPrice,
  modelBillingOf,
  modelBillingRefusal,
  operatorUnmetered,
  paidModelsZeroed,
  storedModelBillings,
  storedModelRates,
} from "./model-prices.ts";

// No price table names it.
const UNLISTED = "werft-test-model-nothing-prices";
const PRIVATE = { network: "private" } as const;
const PUBLIC = { network: "public" } as const;

describe("how a model of a connection is charged, and why", () => {
  test("by the price data, the network, the definition and the model's own setting", () => {
    expect([
      modelBillingOf("claude-sonnet-5", PRIVATE),
      modelBillingOf("deepseek-chat", PRIVATE),
      modelBillingOf(UNLISTED, PRIVATE),
      modelBillingOf(UNLISTED, PUBLIC),
      modelBillingOf("claude-sonnet-5", PUBLIC),
      modelBillingOf("claude-sonnet-5", { ...PRIVATE, billing: "none" }),
      modelBillingOf("claude-sonnet-5", {
        ...PRIVATE,
        billingOverrides: { "claude-sonnet-5": "none" },
      }),
      modelBillingOf("claude-sonnet-5", {
        ...PRIVATE,
        billing: "none",
        billingOverrides: { "claude-sonnet-5": "per_token" },
      }),
    ]).toEqual([
      { billing: "per_token", basis: "table" },
      // The LiteLLM snapshot priced it; nothing does now.
      { billing: "none", basis: "private_unlisted" },
      { billing: "none", basis: "private_unlisted" },
      { billing: "per_token", basis: "unpriced" },
      { billing: "per_token", basis: "table" },
      { billing: "none", basis: "admin_carried" },
      { billing: "none", basis: "admin" },
      { billing: "per_token", basis: "admin" },
    ]);
  });

  test("a model's own setting reaches only that model", () => {
    const connection = {
      ...PRIVATE,
      billingOverrides: { "claude-sonnet-5": "none" as const },
    };
    expect(operatorUnmetered("claude-sonnet-5", connection)).toBe(true);
    expect(operatorUnmetered("claude-opus-5", connection)).toBe(false);
    expect(modelBillingOf("claude-opus-5", connection)).toEqual({
      billing: "per_token",
      basis: "table",
    });
  });
});

describe("what an operator may set a model to", () => {
  test("nothing on a public endpoint costs nothing, and per_token needs a list price", () => {
    expect([
      modelBillingRefusal("claude-sonnet-5", "none", "public"),
      modelBillingRefusal("claude-sonnet-5", "none", "private"),
      modelBillingRefusal(UNLISTED, "per_token", "private"),
      modelBillingRefusal(UNLISTED, "none", "private"),
      modelBillingRefusal("claude-sonnet-5", "per_token", "public"),
    ]).toEqual([
      "billing none needs an endpoint on the internal network",
      null,
      "per_token needs a model the price tables price",
      null,
      null,
    ]);
  });

  test("a list price is what the tables name, by the name as it came", () => {
    expect(
      [
        "claude-sonnet-5",
        "gpt-5.5",
        "anthropic/claude-sonnet-5",
        "deepseek-chat",
        "gpt-5",
        "github_copilot/gpt-5.5",
        UNLISTED,
      ].map(hasListPrice),
    ).toEqual([true, true, true, false, false, false, false]);
  });

  test("rates may be set for a card's name on another route, never for the card's own", () => {
    expect([
      modelBillingRefusal(
        "github_copilot/gpt-5.5",
        "per_token",
        "public",
        true,
      ),
      modelBillingRefusal("gpt-5.5", "per_token", "public", true),
      modelBillingRefusal(
        "anthropic/claude-sonnet-5",
        "per_token",
        "public",
        true,
      ),
    ]).toEqual([
      null,
      "rates are refused for a model the price tables price",
      "rates are refused for a model the price tables price",
    ]);
  });
});

describe("the priced models a connection charges nothing for", () => {
  test("a model of no list price is never one: it is free as the operator's own", () => {
    expect(
      paidModelsZeroed(["claude-sonnet-5", UNLISTED, "claude-opus-5"], {
        billing: "none",
      }),
    ).toEqual(["claude-sonnet-5", "claude-opus-5"]);
    expect(
      paidModelsZeroed(["claude-sonnet-5", "claude-opus-5"], {
        billing: "none",
        billingOverrides: { "claude-opus-5": "per_token" },
      }),
    ).toEqual(["claude-sonnet-5"]);
    expect(
      paidModelsZeroed(["claude-sonnet-5", UNLISTED], {
        billingOverrides: { [UNLISTED]: "none" },
      }),
    ).toEqual([]);
  });

  test("a model the operator's rates priced before the write is one, as a table-priced one is", () => {
    const rates = storedModelRates({
      [UNLISTED]: {
        billing: "per_token",
        rates: { input: "1", output: "2" },
        changed_at: "2026-12-18T00:00:00.000Z",
      },
    });
    expect(
      paidModelsZeroed([UNLISTED, "deepseek-chat"], {
        billingOverrides: { [UNLISTED]: "none", "deepseek-chat": "none" },
        rates,
      }),
    ).toEqual([UNLISTED]);
    // Rates without the operator's word to charge nothing zero nothing.
    expect(paidModelsZeroed([UNLISTED], { rates })).toEqual([]);
  });
});

test("a stored setting in another shape says nothing", () => {
  expect(
    storedModelBillings({
      "claude-sonnet-5": { billing: "none", changed_by: null, changed_at: "" },
      "claude-opus-5": { billing: "free" },
      "gpt-5": "none",
    }),
  ).toEqual({ "claude-sonnet-5": "none" });
  expect(storedModelBillings(null)).toEqual({});
});
