import { describe, expect, test } from "bun:test";
import { MODEL_OF_FAMILY } from "@werft-ai/contracts";
import {
  hasListPrice,
  modelBillingOf,
  modelBillingRefusal,
  modelHasPrice,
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

  test.each(
    Object.entries(MODEL_OF_FAMILY).flatMap(([family, model]) => [
      [family, model],
      [`${model}[1m]`, model],
    ]) as [string, string][],
  )(
    "%s is priced, and charged as the operator set it, as the %s its calls reach",
    (name, model) => {
      expect(modelHasPrice(name, undefined)).toBe(true);
      for (const connection of [PUBLIC, PRIVATE]) {
        expect(modelBillingOf(name, connection)).toEqual(
          modelBillingOf(model, connection),
        );
      }
      const connection = {
        ...PRIVATE,
        billingOverrides: { [model]: "none" as const },
      };
      for (const called of [name, model]) {
        expect(operatorUnmetered(called, connection)).toBe(true);
        expect(modelBillingOf(called, connection).basis).toBe("admin");
        expect(paidModelsZeroed([called], connection)).toEqual([called]);
      }
      expect(operatorUnmetered("claude-opus-5", connection)).toBe(false);
    },
  );

  test.each(
    Object.entries(MODEL_OF_FAMILY).flatMap(([family, model]) => [
      [family, model],
      [`${model}[1m]`, model],
    ]) as [string, string][],
  )(
    "what is kept under %s itself sets nothing, for it or for %s",
    (name, model) => {
      for (const called of [name, model]) {
        const free = { ...PRIVATE, billingOverrides: { [name]: "none" } };
        expect(operatorUnmetered(called, free as never)).toBe(false);
        expect(modelBillingOf(called, free as never)).toEqual({
          billing: "per_token",
          basis: "table",
        });
        expect(paidModelsZeroed([called], free as never)).toEqual([]);
        // The connection's own word still holds for it.
        expect(
          operatorUnmetered(called, {
            billing: "none",
            billingOverrides: { [name]: "per_token" },
          }),
        ).toBe(true);
      }
    },
  );

  test("the operator's rates are read under the name a call reaches the model by, and a name ending in [1m] takes them from there", () => {
    const set = {
      billing: "per_token",
      rates: { input: "1", output: "2" },
      changed_at: "2026-12-18T00:00:00.000Z",
    };
    const long = `${UNLISTED}[1m]`;
    for (const name of [UNLISTED, long]) {
      expect(
        modelHasPrice(name, storedModelRates({ [UNLISTED]: set }) ?? undefined),
      ).toBe(true);
      expect(
        modelHasPrice(name, storedModelRates({ [long]: set }) ?? undefined),
      ).toBe(false);
    }
  });
});

describe("a route no price page confirmed", () => {
  // One of each kind of name the price tables leave out: a Bedrock model the
  // list has no row for, a Mantle and a GovCloud route, an Azure and a Vertex
  // name, a reseller's, a bare unknown.
  const UNCONFIRMED = [
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "global.anthropic.claude-sonnet-4-20250514-v1:0",
    "bedrock_mantle/us-gov-west-1/anthropic.claude-sonnet-4-5-20250929-v1:0",
    "azure_ai/claude-sonnet-4-5",
    "azure/gpt-5.5-2026-04-23",
    "vertex_ai/claude-mythos-5-2",
    "deepinfra/anthropic/claude-opus-5",
    UNLISTED,
  ];

  test("is one state on every route of a network, never a price, a zero or a blank", () => {
    for (const [connection, state] of [
      [PUBLIC, { billing: "per_token", basis: "unpriced" }],
      [PRIVATE, { billing: "none", basis: "private_unlisted" }],
    ] as const) {
      expect(
        UNCONFIRMED.map((model) => [model, modelBillingOf(model, connection)]),
      ).toEqual(UNCONFIRMED.map((model) => [model, state]));
    }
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
