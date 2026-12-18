import { describe, expect, test } from "bun:test";
import { type ProviderUsage, storedModelRates } from "./model-prices.ts";
import {
  admitsReservations,
  priceReservation,
  reservationCostUsd,
  reservationTokens,
} from "./reservations.ts";

const nothing: ProviderUsage = {
  model: "claude-sonnet-5",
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
  estimated: true,
};

describe("reservationCostUsd", () => {
  test("a Claude reserve pays its whole prompt as hour-long cache writes", () => {
    // claude-sonnet-5: $2 in, $10 out per million; an hour-long write is 2×.
    expect(
      reservationCostUsd({
        ...nothing,
        inputTokens: 1_000_000,
        outputTokens: 1_000_000,
      }),
    ).toBeCloseTo(1 * 2 * 2 + 10, 9);
  });

  test("an OpenAI reserve pays its whole prompt as twelve-hour cache writes", () => {
    // gpt-5.5: $5 in, $30 out per million; a twelve-hour write is 2.5×.
    expect(
      reservationCostUsd({
        ...nothing,
        model: "gpt-5.5",
        inputTokens: 100_000,
        outputTokens: 100_000,
      }),
    ).toBeCloseTo(0.1 * 5 * 2.5 + 0.1 * 30, 9);
  });
});

describe("priceReservation", () => {
  test("a request whose bytes overrun the longest prompt its model's card prices is priced at that prompt, not refused for its size", () => {
    const big: ProviderUsage = {
      ...nothing,
      model: "claude-sonnet-4-5",
      inputTokens: 210_000,
      outputTokens: 1_000,
    };
    const atContext = priceReservation({ ...big, inputTokens: 200_000 });
    expect(atContext.pricedBy).toBe("table");
    expect(priceReservation(big)).toEqual(atContext);
    expect(
      admitsReservations({ costUsd: 1_000_000, tokens: null })({
        costUsd: 0,
        providerTokens: 0,
        unknownPriceCalls: 0,
        unmetered: false,
        network: "public",
        reserves: [big],
      }),
    ).toBe(true);
    // An OpenAI card covers its own longer prompt, not an older Claude card's.
    const openAi: ProviderUsage = {
      ...big,
      model: "gpt-5.4-mini",
      inputTokens: 300_000,
    };
    const atOwnLimit = priceReservation({ ...openAi, inputTokens: 272_000 });
    expect(atOwnLimit.pricedBy).toBe("table");
    expect(priceReservation({ ...openAi, inputTokens: 272_001 })).toEqual(
      atOwnLimit,
    );
    expect(priceReservation(openAi)).toEqual(atOwnLimit);
    // A model nothing prices stays unpriced, whatever its size.
    expect(
      priceReservation({ ...big, model: "werft-test-model-nothing-prices" })
        .pricedBy,
    ).toBe("unknown");
  });
});

describe("admitsReservations", () => {
  const reserve: ProviderUsage = {
    ...nothing,
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
  };
  const cost = reservationCostUsd(reserve);

  test("admits while stored spend and every reserve stay under the cost limit, and not at it", () => {
    const admits = admitsReservations({
      costUsd: 3 * cost,
      tokens: null,
    });
    const held = {
      costUsd: cost - 0.01,
      providerTokens: 0,
      unknownPriceCalls: 0,
      unmetered: false,
      network: "public" as const,
    };
    expect(admits({ ...held, reserves: [reserve] })).toBe(true);
    expect(admits({ ...held, reserves: [reserve, reserve] })).toBe(true);
    expect(
      admits({ ...held, costUsd: cost, reserves: [reserve, reserve] }),
    ).toBe("spend");
  });

  describe("a sum within a micro-USD of the cost limit", () => {
    // claude-sonnet-5 reads a cached token at $0.2 per million: two cost 0.4
    // micro-USD, three cost 0.6.
    const fragment = (cacheReadInputTokens: number): ProviderUsage => ({
      ...nothing,
      cacheReadInputTokens,
    });
    const admits = admitsReservations({ costUsd: 5, tokens: null });
    const held = {
      costUsd: 4.999999,
      providerTokens: 0,
      unknownPriceCalls: 0,
      unmetered: false,
      network: "public" as const,
    };

    test("reserves that each cost under a micro-USD are refused once they reach the cost limit together", () => {
      expect(reservationCostUsd(fragment(2)) * 1e6).toBeCloseTo(0.4, 9);
      expect(
        admits({ ...held, reserves: [fragment(2), fragment(2), fragment(2)] }),
      ).toBe("spend");
    });

    test("a sum more than half a micro-USD under the cost limit is admitted", () => {
      expect(admits({ ...held, reserves: [fragment(2)] })).toBe(true);
    });

    test("a sum less than half a micro-USD under the cost limit is refused: in whole micro-USD it has reached it", () => {
      expect(reservationCostUsd(fragment(3)) * 1e6).toBeCloseTo(0.6, 9);
      expect(admits({ ...held, reserves: [fragment(3)] })).toBe("spend");
    });

    test("amounts that reach the cost limit exactly are refused though float addition leaves their sum just under it", () => {
      const dime: ProviderUsage = { ...nothing, outputTokens: 10_000 };
      expect(reservationCostUsd(dime)).toBe(0.1);
      expect(0.7 + 0.1).toBeLessThan(0.8);
      expect(
        admitsReservations({ costUsd: 0.8, tokens: null })({
          ...held,
          costUsd: 0.7,
          reserves: [dime],
        }),
      ).toBe("spend");
    });
  });

  test("an unmetered session's reserves cost nothing but their tokens count", () => {
    const admits = admitsReservations({
      costUsd: 1,
      tokens: 3 * reservationTokens(reserve),
    });
    const held = {
      costUsd: 0,
      providerTokens: 0,
      unknownPriceCalls: 0,
      unmetered: true,
      network: "private" as const,
    };
    expect(admits({ ...held, reserves: [reserve, reserve] })).toBe(true);
    expect(admits({ ...held, reserves: [reserve, reserve, reserve] })).toBe(
      "spend",
    );
    expect(admits({ ...held, unmetered: false, reserves: [reserve] })).toBe(
      "spend",
    );
  });

  test("a reserve's tokens are what the provider_usage trigger would add", () => {
    expect(
      reservationTokens({
        ...nothing,
        inputTokens: 1,
        cacheCreationInputTokens: 20,
        cacheReadInputTokens: 300,
        outputTokens: 4_000,
      }),
    ).toBe(4_321);
  });
});

describe("a model of unknown price", () => {
  // A model no table and no snapshot entry names.
  const unknown: ProviderUsage = {
    ...nothing,
    model: "no-table-and-no-snapshot-names-this",
    inputTokens: 600,
    outputTokens: 400,
  };
  const known: ProviderUsage = { ...unknown, model: "claude-sonnet-5" };
  // No other limit in the way.
  const admits = admitsReservations({ costUsd: 1_000_000, tokens: null });
  const session = {
    costUsd: 0,
    providerTokens: 0,
    unknownPriceCalls: 0,
    unmetered: false,
    network: "public" as const,
  };

  test("a reserve for an unpriced model holds no amount", () => {
    expect(priceReservation(unknown)).toEqual({
      costUsd: 0,
      pricedBy: "unknown",
    });
  });

  test("a metered session opens no call that names an unpriced model, however far under its limits", () => {
    expect(admits({ ...session, reserves: [known] })).toBe(true);
    expect(admits({ ...session, reserves: [unknown] })).toBe(
      "unknown_price_tokens",
    );
    // Another call's reserve for one refuses the next as well.
    expect(admits({ ...session, reserves: [unknown, known] })).toBe(
      "unknown_price_tokens",
    );
  });

  test("once an answer was marked as of unknown price, the session's next call is refused, priced or not", () => {
    expect(
      admits({ ...session, unknownPriceCalls: 1, reserves: [known] }),
    ).toBe("unknown_price_tokens");
  });

  test("the refusal is told apart from the cost limit, whatever the spend", () => {
    const tight = admitsReservations({ costUsd: 5, tokens: null });
    expect(tight({ ...session, costUsd: 5, reserves: [known] })).toBe("spend");
    expect(tight({ ...session, costUsd: 5, reserves: [unknown] })).toBe(
      "unknown_price_tokens",
    );
    expect(tight({ ...session, costUsd: 0, reserves: [unknown] })).toBe(
      "unknown_price_tokens",
    );
  });

  test("an unmetered session (billing: none) calls an unpriced model as before", () => {
    expect(
      admits({ ...session, unmetered: true, reserves: [unknown, unknown] }),
    ).toBe(true);
    expect(
      admits({
        ...session,
        unmetered: true,
        unknownPriceCalls: 1,
        reserves: [unknown],
      }),
    ).toBe(true);
    // Its tokens still count toward its token limit.
    const byTokens = admitsReservations({
      costUsd: 1,
      tokens: reservationTokens(unknown),
    });
    expect(byTokens({ ...session, unmetered: true, reserves: [unknown] })).toBe(
      "spend",
    );
  });

  describe("inside the operator's network", () => {
    const inside = { ...session, network: "private" as const };

    test("a call to an unpriced model opens at no amount", () => {
      expect(admits({ ...inside, reserves: [unknown, unknown] })).toBe(true);
      // No amount: a limit of a hundredth of a cent still admits it.
      const tight = admitsReservations({ costUsd: 0.0001, tokens: null });
      expect(tight({ ...inside, reserves: [unknown] })).toBe(true);
    });

    test("a call to a priced model is charged its price, on the cost limit as anywhere", () => {
      // claude-sonnet-5 reserves 600 prompt tokens as hour-long writes at
      // $4 and 400 output at $10 per million: $0.0064.
      expect(
        admitsReservations({ costUsd: 0.0065, tokens: null })({
          ...inside,
          reserves: [known],
        }),
      ).toBe(true);
      expect(
        admitsReservations({ costUsd: 0.0064, tokens: null })({
          ...inside,
          reserves: [known],
        }),
      ).toBe("spend");
    });

    test("an answer marked as of unknown price does not refuse the next call", () => {
      expect(
        admits({ ...inside, unknownPriceCalls: 1, reserves: [known] }),
      ).toBe(true);
    });
  });
});

describe("a model the operator gave its own rates", () => {
  const SET_AT = "2026-12-15T10:00:00.000Z";
  const own: ProviderUsage = {
    ...nothing,
    model: "qwen3-coder-own-rates",
    inputTokens: 1_000_000,
    outputTokens: 100_000,
  };
  const rates = storedModelRates({
    [own.model]: {
      billing: "per_token",
      rates: { input: "0.5", output: "2" },
      changed_at: SET_AT,
    },
  });
  const session = {
    costUsd: 0,
    providerTokens: 0,
    unknownPriceCalls: 0,
    unmetered: false,
    network: "public" as const,
  };

  test("its reserve is priced by them, the prompt as long-lived writes at 2.5 times input: $1.25 + $0.20", () => {
    const priced = priceReservation(own, rates);
    expect(priced.pricedBy).toBe("admin");
    expect(priced.ratesSetAt).toBe(SET_AT);
    expect(priced.costUsd).toBeCloseTo(1.45, 9);
    expect(reservationCostUsd(own, rates)).toBeCloseTo(1.45, 9);
  });

  test("a metered session on a public endpoint opens the call, counted on its cost limit", () => {
    expect(
      admitsReservations({ costUsd: 1.46, tokens: null })({
        ...session,
        rates,
        reserves: [own],
      }),
    ).toBe(true);
    expect(
      admitsReservations({ costUsd: 1.45, tokens: null })({
        ...session,
        rates,
        reserves: [own],
      }),
    ).toBe("spend");
  });

  test("without the rates the same call has no price and is refused", () => {
    expect(
      admitsReservations({ costUsd: 1_000_000, tokens: null })({
        ...session,
        reserves: [own],
      }),
    ).toBe("unknown_price_tokens");
  });
});
