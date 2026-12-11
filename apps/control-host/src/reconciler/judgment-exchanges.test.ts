import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { JudgmentSettledLine } from "@werft-ai/db";
import { runJudgmentExchangeSettle } from "./judgment-exchanges.ts";

describe("runJudgmentExchangeSettle", () => {
  test("passes the batch size and dry run on, logs each settled call as it commits and the rows deleted", async () => {
    const line: JudgmentSettledLine = {
      exchangeId: randomUUID(),
      judgmentId: randomUUID(),
      model: "gpt-6-luna",
      inputTokens: 5_000,
      costUsd: 0.001,
      pricedBy: "table",
    };
    const logged: [string, string, Record<string, unknown>][] = [];
    const asked: { dryRun: boolean; limit: number }[] = [];
    const result = await runJudgmentExchangeSettle({
      environment: { RECONCILER_BATCH_SIZE: "7", RECONCILER_DRY_RUN: "1" },
      logger: {
        info: (message, fields) => logged.push(["info", message, fields ?? {}]),
        warn: (message, fields) => logged.push(["warn", message, fields ?? {}]),
      },
      settle: async ({ dryRun, limit, onSettled }) => {
        asked.push({ dryRun, limit });
        onSettled(line);
        return { settled: [line], deleted: 2 };
      },
    });
    expect(result).toEqual({ settled: [line], deleted: 2 });
    expect(asked).toEqual([{ dryRun: true, limit: 7 }]);
    expect(logged).toEqual([
      [
        "warn",
        "Judgment exchange settled as estimated",
        {
          dry_run: true,
          exchange_id: line.exchangeId,
          judgment_id: line.judgmentId,
          model: "gpt-6-luna",
          input_tokens: 5_000,
          cost_usd: 0.001,
          priced_by: "table",
        },
      ],
      ["info", "Judgment exchanges deleted", { dry_run: true, deleted: 2 }],
    ]);
  });

  test("logs nothing when nothing was settled or deleted", async () => {
    const logged: string[] = [];
    await runJudgmentExchangeSettle({
      environment: {},
      logger: {
        info: (message) => logged.push(message),
        warn: (message) => logged.push(message),
      },
      settle: async () => ({ settled: [], deleted: 0 }),
    });
    expect(logged).toEqual([]);
  });
});
