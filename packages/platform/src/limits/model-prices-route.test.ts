import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  modelBillingRefusal,
  type ProviderUsage,
  priceProviderUsage,
  snapshotCarryFor,
} from "./model-prices.ts";
import {
  ROUTE_ROWS,
  type RouteRow,
  routePrices,
  routeRatesFor,
} from "./model-prices-route.ts";
import { TIERED_CARDS } from "./model-prices-tiered.ts";

const PAGE = "https://example.com/pricing";

const FIXTURE: Record<string, RouteRow> = {
  "acme/plain-1": {
    source: [PAGE],
    checked: "2026-12-18",
    note: "a fixture",
    input: 1,
    output: 2,
  },
  "acme/cached-1": {
    source: [PAGE],
    checked: "2026-12-18",
    note: "a fixture",
    input: 1,
    output: 2,
    cacheRead: 0.1,
    cacheWrite: 1.25,
  },
};

describe("the route table's lookup", () => {
  const { ratesFor, names } = routePrices(FIXTURE);

  test("a row's rates are its own, a part the page gives no rate for left out", () => {
    expect(ratesFor("acme/plain-1")).toEqual({ input: 1, output: 2 });
    expect(ratesFor("acme/cached-1")).toEqual({
      input: 1,
      output: 2,
      cacheRead: 0.1,
      cacheWrite: 1.25,
    });
  });

  test("a name is looked up as it is: the caller strips a gateway prefix", () => {
    expect(ratesFor("plain-1")).toBeUndefined();
    expect(ratesFor("gateway/acme/plain-1")).toBeUndefined();
    expect(ratesFor("ACME/plain-1")).toBeUndefined();
    expect(ratesFor("constructor")).toBeUndefined();
    expect(names("acme/plain-1")).toBe(true);
    expect(names("gateway/acme/plain-1")).toBe(false);
    expect(names("toString")).toBe(false);
  });

  test("a row that would undercharge or cite nothing fails the load", () => {
    const one = FIXTURE["acme/plain-1"] as RouteRow;
    const refused: RouteRow[] = [
      // No input rate, no output rate.
      { ...one, input: 0 },
      { ...one, output: 0 },
      { ...one, input: -1 },
      // A cache rate that is not a rate.
      { ...one, cacheRead: 0 },
      { ...one, cacheWrite: -1 },
      // A source that is not https, or none.
      { ...one, source: ["http://example.com/pricing"] },
      { ...one, source: [] },
      // A day that is not one, no note.
      { ...one, checked: "2026-13-01" },
      { ...one, note: "" },
    ];
    for (const row of refused) {
      expect(() => routePrices({ "acme/bad-1": row })).toThrow();
    }
    expect(() =>
      routePrices({
        "acme/extra-1": { ...one, until: "2026-12-31" } as unknown as RouteRow,
      }),
    ).toThrow();
  });
});

describe("the route table as read from the pages on 2026-12-18", () => {
  test("has every row at the rates of the confirmed csv, none at the snapshot's", () => {
    const part = (rate: number | undefined) =>
      rate === undefined ? "" : String(rate);
    const actual = Object.entries(ROUTE_ROWS).map(([name, row]) =>
      [
        name,
        row.input,
        row.output,
        part(row.cacheRead),
        part(row.cacheWrite),
        row.checked,
      ].join(","),
    );
    const expected = readFileSync(
      join(import.meta.dir, "model-prices-route.expected.csv"),
      "utf8",
    )
      .trim()
      .split("\n")
      .slice(1);
    expect(expected.length).toBe(65);
    expect(actual.sort()).toEqual(expected.sort());
  });

  test("keeps a name in one table only, tiered or route", () => {
    for (const name of Object.keys(ROUTE_ROWS)) {
      expect([name, Object.hasOwn(TIERED_CARDS, name)]).toEqual([name, false]);
    }
  });

  test("a reseller row names its page, its day and how it was read", () => {
    expect(ROUTE_ROWS["kyma/claude-opus-5"]).toEqual({
      source: ["https://kymaapi.com/models/claude-opus-5"],
      checked: "2026-12-18",
      note: "Kyma list price on its model page and public models API, one rate for every prompt length; no cache write rate listed",
      input: 6.75,
      output: 33.75,
      cacheRead: 0.675,
    });
    expect(ROUTE_ROWS["hostinger_router/claude-sonnet-5"]).toMatchObject({
      source: ["https://www.hostinger.com/ai-router"],
      checked: "2026-12-18",
      input: 2.4,
      output: 12,
    });
    expect(ROUTE_ROWS["aihubmix/claude-fable-5"]).toEqual({
      source: ["https://aihubmix.com/model/claude-fable-5"],
      checked: "2026-12-18",
      note: "AIHubMix reseller price, the same on its model page and public models API",
      input: 11,
      output: 55,
      cacheRead: 1.1,
      cacheWrite: 13.75,
    });
  });

  test("an Azure row is the Global Standard deployment's, whatever a Data Zone costs", () => {
    expect(ROUTE_ROWS["azure/gpt-5.1"]).toEqual({
      source: [
        "https://prices.azure.com/api/retail/prices?currencyCode=USD&$filter=serviceName%20eq%20%27Foundry%20Models%27%20and%20productName%20eq%20%27Azure%20OpenAI%20GPT5%27",
      ],
      checked: "2026-12-18",
      note: "Azure Global Standard deployment; Data Zone and Regional rates differ",
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
    });
    // Azure's meters do not split by version: the dated name is the base's.
    expect(ROUTE_ROWS["azure/gpt-5.1-2025-11-13"]).toMatchObject({
      note: "Azure Global Standard deployment; Azure meters do not split by model version, so the base model's rates stand for the dated name",
      input: 1.25,
      output: 10,
      cacheRead: 0.125,
    });
    expect(ROUTE_ROWS["azure_ai/claude-opus-5-5"]).toEqual({
      source: [
        "https://platform.claude.com/docs/en/about-claude/pricing#claude-in-microsoft-foundry-pricing",
      ],
      checked: "2026-12-18",
      note: "Global Standard deployment; Foundry bills a Claude model at the standard Claude rates (Anthropic's pricing page)",
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    });
  });

  test("a Vertex AI row is the Global endpoint's, the five-minute cache write", () => {
    expect(ROUTE_ROWS["vertex_ai/claude-sonnet-5-5"]).toEqual({
      source: ["https://cloud.google.com/model-garden/partner-models/pricing"],
      checked: "2026-12-18",
      note: "Vertex AI Global endpoint, every prompt length at one rate; multi-region and regional endpoints cost 10% more; cache write is the 5-minute rate",
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
    });
  });

  test("leaves out what no page prices in USD per token, a subscription, and a hole", () => {
    for (const name of [
      // Snowflake lists credits only.
      "snowflake/claude-opus-5",
      // A subscription product.
      "github_copilot/claude-sonnet-5",
      // Vertex leaves the input rate past 200K empty.
      "vertex_ai/claude-opus-5-5",
      // Azure has no GPT-5.5 Pro, nor a gpt-5.5 version of 2026-04-23.
      "azure/gpt-5.5-pro",
      "azure/gpt-5.5-2026-04-23",
      "azure_ai/gpt-5.5-2026-04-23",
      // Foundry does not list Sonnet 4.5.
      "azure_ai/claude-sonnet-4-5",
    ]) {
      expect([
        name,
        Object.hasOwn(ROUTE_ROWS, name) || Object.hasOwn(TIERED_CARDS, name),
      ]).toEqual([name, false]);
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

describe("a call on a route the route table names", () => {
  const MILLION = 1_000_000;
  const call = (model: string, part: Partial<ProviderUsage>) =>
    priceProviderUsage({ ...nothing, model, ...part });

  test("azure/gpt-5.6-sol is charged Azure's $4 in, $20 out by the table, not OpenAI's $5 and $30", () => {
    // A short prompt: 100,000 input tokens and a million output tokens.
    const short = { inputTokens: 100_000, outputTokens: MILLION };
    const azure = call("azure/gpt-5.6-sol", short);
    expect(azure.pricedBy).toBe("table");
    expect(azure.costUsd).toBeCloseTo(0.4 + 20, 9);
    // The OpenAI card of the bare name: another route's price, never borrowed.
    expect(call("gpt-5.6-sol", short).costUsd).toBeCloseTo(0.5 + 30, 9);
    // The same card for the Foundry name, with its long tier past 272,000.
    const at = (inputTokens: number) =>
      call("azure_ai/gpt-5.6-sol", { inputTokens, outputTokens: MILLION });
    expect(at(272_000).costUsd).toBeCloseTo(1.088 + 20, 9);
    expect(at(272_001).costUsd).toBeCloseTo(2.176008 + 30, 9);
  });

  test("a part the page gives is charged at the row's rate, a part it does not from the input rate", () => {
    // kyma/claude-opus-5: $6.75 in, $0.675 read; no write rate: 1.25x input.
    expect(
      call("kyma/claude-opus-5", { cacheReadInputTokens: MILLION }).costUsd,
    ).toBeCloseTo(0.675, 9);
    expect(
      call("kyma/claude-opus-5", { cacheCreationInputTokens: MILLION }).costUsd,
    ).toBeCloseTo(6.75 * 1.25, 9);
    // vertex_ai/claude-opus-5: $6.25 for a five-minute write, from the page.
    expect(
      call("vertex_ai/claude-opus-5", { cacheCreationInputTokens: MILLION })
        .costUsd,
    ).toBeCloseTo(6.25, 9);
    // hostinger_router/gpt-5.2: no cache rate at all, so a read costs the input.
    expect(
      call("hostinger_router/gpt-5.2", { cacheReadInputTokens: MILLION })
        .costUsd,
    ).toBeCloseTo(2.1, 9);
  });

  test("is found by its own name only: a gateway's prefix is stripped once, a bare name is no route's", () => {
    const own = call("kyma/claude-opus-5", { inputTokens: MILLION });
    expect(own).toEqual({ costUsd: 6.75, pricedBy: "table" });
    expect(
      call("litellm_proxy/kyma/claude-opus-5", { inputTokens: MILLION }),
    ).toEqual(own);
    expect(routeRatesFor("claude-opus-5")).toBeUndefined();
    // The Claude card prices the bare name, with the platform's own multiples.
    expect(call("claude-opus-5", { inputTokens: MILLION }).costUsd).toBeCloseTo(
      5,
      9,
    );
    expect(routeRatesFor("Kyma/claude-opus-5")).toBeUndefined();
  });

  test("a table price beats operator rates already stored for the same name", () => {
    const model = "azure/gpt-5.6-sol";
    const book = {
      [model]: { input: 9, output: 9, setAt: "2026-12-01T00:00:00Z" },
    };
    const usage = { inputTokens: MILLION, outputTokens: MILLION };
    expect(priceProviderUsage({ ...nothing, model, ...usage }, book)).toEqual(
      priceProviderUsage({ ...nothing, model, ...usage }),
    );
    expect(modelBillingRefusal(model, "per_token", "public", true)).toBe(
      "rates are refused for a model the price tables price",
    );
  });

  test("is not carried into a connection's operator rates, the snapshot's price or not", () => {
    expect(
      snapshotCarryFor(
        {
          models: ["kyma/claude-opus-5", "azure/gpt-5.6-sol"],
          set: new Set(),
        },
        new Map(),
      ),
    ).toEqual({ rates: {}, notCarried: [] });
  });
});
