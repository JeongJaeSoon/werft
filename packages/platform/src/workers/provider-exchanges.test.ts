import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { BudgetAccountId, BudgetOwnerKind } from "@werft-ai/contracts";
import type {
  ProviderExchangeLedger,
  ProviderExchangeOpenResult,
} from "../limits/index.ts";
import {
  type ProviderExchangeCall,
  type ProviderExchangeDeps,
  providerExchangesOf,
} from "./provider-exchanges.ts";

const logger = { info: () => {}, warn: () => {} };

const callOf = (): ProviderExchangeCall => ({
  exchangeId: randomUUID(),
  sessionId: randomUUID(),
  attemptId: randomUUID(),
  reserve: {
    model: "claude-sonnet-5-5",
    inputTokens: 10,
    outputTokens: 10,
    cacheCreationInputTokens: 0,
    cacheCreation1hInputTokens: 0,
    cacheReadInputTokens: 0,
    speed: "standard",
    inferenceGeo: "unknown",
    webSearchRequests: 0,
    webFetchRequests: 0,
    codeExecutionRequests: 0,
    estimated: false,
  },
});

type AccountRefusal = Parameters<
  NonNullable<ProviderExchangeDeps["recordAccountRefusal"]>
>[0];

/** The open the budget account refuses, and what the proxy kept of it. */
async function refusedByAccount(
  refused: {
    owner: BudgetOwnerKind | null;
    reserveCostUsd?: number;
    budgetLeftUsd?: number;
  },
  turnId: string | null,
) {
  const call = callOf();
  const kept: AccountRefusal[] = [];
  const exchanges = providerExchangesOf({
    ledger: {
      open: async (): Promise<ProviderExchangeOpenResult> => ({
        outcome: "budget_exceeded",
        by: "account",
        accountId: randomUUID() as BudgetAccountId,
        ...refused,
      }),
    } as unknown as ProviderExchangeLedger,
    logger,
    budgetOf: async () => ({ choice: undefined, turnId }),
    recordAccountRefusal: async (refusal) => {
      kept.push(refusal);
      return "kept";
    },
  });
  const error = await exchanges.open(call, false).then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  return { call, kept, error };
}

describe("providerExchangesOf open, refused by a budget account", () => {
  test("keeps the reserve cost that alone took the account over its line, and what was left, on the session's refusal", async () => {
    const turnId = randomUUID();
    const { call, kept, error } = await refusedByAccount(
      { owner: "team", reserveCostUsd: 0.056832, budgetLeftUsd: 0.01 },
      turnId,
    );
    expect(kept).toStrictEqual([
      {
        sessionId: call.sessionId,
        attemptId: call.attemptId,
        turnId,
        owner: "team",
        reserveCostUsd: 0.056832,
        budgetLeftUsd: 0.01,
      },
    ]);
    expect(error).toMatchObject({ status: 403, code: "BUDGET_EXCEEDED" });
  });

  test("keeps no reserve cost key when the refusal names none", async () => {
    const { call, kept } = await refusedByAccount({ owner: "user" }, null);
    expect(kept).toStrictEqual([
      {
        sessionId: call.sessionId,
        attemptId: call.attemptId,
        turnId: null,
        owner: "user",
      },
    ]);
  });
});
