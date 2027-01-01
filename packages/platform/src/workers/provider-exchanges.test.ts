import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { BudgetAccountId, BudgetOwnerKind } from "@werft-ai/contracts";
import type {
  BudgetChoice,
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
  choice?: BudgetChoice,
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
    budgetOf: async () => ({ choice, turnId }),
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

  test.each([
    ["none", 80],
    ["user", 100],
  ] as const)(
    "keeps what share of the budget a call of root kind %s was held to beside what was left",
    async (rootKind, percent) => {
      const { kept } = await refusedByAccount(
        { owner: "agent", reserveCostUsd: 2, budgetLeftUsd: 1 },
        null,
        { rootKind, owner: null },
      );
      expect(kept).toMatchObject([
        { budgetLeftUsd: 1, budgetLinePercent: percent },
      ]);
    },
  );

  describe("because other calls hold what it needs", () => {
    const amounts = { reserveUsd: 6, spentUsd: 1, heldUsd: 6, limitUsd: 10 };
    const heldByOthers = () => {
      const logged: [string, Record<string, unknown> | undefined][] = [];
      const kept: AccountRefusal[] = [];
      const exchanges = providerExchangesOf({
        ledger: {
          open: async (): Promise<ProviderExchangeOpenResult> => ({
            outcome: "budget_exceeded",
            by: "account",
            accountId: randomUUID() as BudgetAccountId,
            owner: "agent",
            reserveCostUsd: 6,
            budgetLeftUsd: 3,
            budgetHeld: true,
            amounts,
          }),
        } as unknown as ProviderExchangeLedger,
        logger: {
          info: (message: string, fields?: Record<string, unknown>) =>
            void logged.push([message, fields]),
          warn: () => {},
        },
        budgetOf: async () => ({ choice: undefined, turnId: "3" }),
        recordAccountRefusal: async (refusal) => {
          kept.push(refusal);
          return "recorded";
        },
      });
      return { exchanges, logged, kept };
    };

    test("one that waits is told held, with nothing logged or kept on its session", async () => {
      const { exchanges, logged, kept } = heldByOthers();
      expect(await exchanges.open(callOf(), false, true)).toBe("held");
      expect(logged).toEqual([]);
      expect(kept).toEqual([]);
    });

    test.each([
      ["a budget spent", { by: "account", owner: "agent" }],
      ["a budget of 0", { by: "account", owner: "agent", budgetZero: true }],
      ["the session's own limit", { by: "session", limit: "spend" }],
    ] as const)(
      "one that waits is refused at once, and kept, for %s",
      async (_, refused) => {
        const kept: unknown[] = [];
        const keep = async (refusal: unknown) => {
          kept.push(refusal);
          return "recorded";
        };
        const exchanges = providerExchangesOf({
          ledger: {
            open: async () => ({
              outcome: "budget_exceeded",
              accountId: null,
              owner: null,
              ...refused,
            }),
          } as unknown as ProviderExchangeLedger,
          logger,
          recordAccountRefusal: keep,
          recordSessionRefusal: keep,
        });
        await expect(
          exchanges.open(callOf(), false, true),
        ).rejects.toMatchObject({ status: 403, code: "BUDGET_EXCEEDED" });
        expect(kept).toHaveLength(1);
      },
    );

    test("one that waits no longer is refused: the log names what it needed, what was spent and what others held, and the session keeps why", async () => {
      const { exchanges, logged, kept } = heldByOthers();
      await expect(exchanges.open(callOf(), false)).rejects.toMatchObject({
        status: 403,
        code: "BUDGET_EXCEEDED",
      });
      expect(logged[0]).toEqual([
        "Provider exchange refused for the budget",
        expect.objectContaining({
          budget_reason: "held",
          reserve_usd: 6,
          budget_spent_usd: 1,
          budget_held_usd: 6,
          budget_limit_usd: 10,
        }),
      ]);
      expect(kept).toEqual([expect.objectContaining({ budgetHeld: true })]);
    });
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
