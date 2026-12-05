import { describe, expect, test } from "bun:test";
import type { EndedAttemptSettledLine } from "@werft-ai/db";
import { runEndedAttemptExchangeSettle } from "./ended-attempt-exchanges.ts";

const LINE: EndedAttemptSettledLine = {
  exchangeId: "11111111-1111-4111-8111-111111111111",
  sessionId: "22222222-2222-4222-8222-222222222222",
  attemptId: "att-1",
  usage: {
    model: "claude-sonnet-5",
    inputTokens: 10_000,
    outputTokens: 0,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "standard",
    inferenceGeo: "unknown",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: true,
  },
  costUsd: 0.022,
  pricedBy: "table",
};

describe("runEndedAttemptExchangeSettle", () => {
  test("passes the batch size and dry run on, and logs each settled call as it commits", async () => {
    const warned: [string, Record<string, unknown>][] = [];
    const asked: { dryRun: boolean; limit: number }[] = [];
    const lines = await runEndedAttemptExchangeSettle({
      environment: { RECONCILER_BATCH_SIZE: "7", RECONCILER_DRY_RUN: "1" },
      logger: {
        info: () => {},
        warn: (message, fields) => warned.push([message, fields ?? {}]),
      },
      settle: async ({ dryRun, limit, onSettled }) => {
        asked.push({ dryRun, limit });
        onSettled(LINE);
        return [LINE];
      },
    });
    expect(lines).toEqual([LINE]);
    expect(asked).toEqual([{ dryRun: true, limit: 7 }]);
    expect(warned).toEqual([
      [
        "Provider exchange of an ended attempt settled as estimated",
        {
          dry_run: true,
          exchange_id: LINE.exchangeId,
          session_id: LINE.sessionId,
          attempt_id: "att-1",
          model: "claude-sonnet-5",
          input_tokens: 10_000,
          output_tokens: 0,
          cost_usd: 0.022,
          priced_by: "table",
        },
      ],
    ]);
  });
});
