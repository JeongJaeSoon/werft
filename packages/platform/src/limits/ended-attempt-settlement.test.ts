import { describe, expect, test } from "bun:test";
import { endedAttemptSettlement } from "./ended-attempt-settlement.ts";
import { priceSettledUsage } from "./model-prices.ts";

const reserve = {
  model: "claude-sonnet-5",
  inputTokens: 490_001,
  outputTokens: 64_000,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};

describe("endedAttemptSettlement", () => {
  test("charges a quarter of the request's bytes as input, rounded up, and no output", () => {
    expect(endedAttemptSettlement(reserve)).toEqual({
      ...reserve,
      inputTokens: 122_501,
      outputTokens: 0,
      estimated: true,
    });
  });

  test("a cut call of about 490 kB on claude-sonnet-5 costs a fraction of its reserve", () => {
    expect(
      priceSettledUsage(
        endedAttemptSettlement(reserve),
        "claude-sonnet-5",
        "public",
      ),
    ).toEqual({ costUsd: 0.2695022, pricedBy: "table" });
  });
});
