import type { BudgetOwnerKind, SessionRefusedLimit } from "@werft-ai/contracts";
import {
  type BudgetChoice,
  budgetLinePercent,
  type ProviderExchangeInput,
  type ProviderExchangeLedger,
} from "../limits/index.ts";
import {
  exchangeBudgetRefusal,
  refusedAmountFields,
} from "./egress-refusals.ts";
import { WorkerGatewayError } from "./worker-gateway.ts";

type Logger = {
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
};

/** A session's provider call as the proxy names it, before any budget. */
export type ProviderExchangeCall = Omit<ProviderExchangeInput, "budget">;

export type ProviderExchangeDeps = {
  ledger: ProviderExchangeLedger;
  logger: Logger;
  /**
   * The budget account an open also holds its call on; undefined, or this
   * absent, the session's limit alone. A release frees what the open held.
   */
  budgetOf?: (call: {
    exchangeId: string;
    sessionId: string;
    attemptId: string;
    title?: boolean;
  }) => Promise<{ choice: BudgetChoice | undefined; turnId: string | null }>;
  /**
   * Keeps an open a budget account refused on its session, where the
   * session's attention and its Slack thread read it. Absent, the log alone.
   */
  recordAccountRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    /** The public id of the turn the call was chosen for, as logged. */
    turnId: string | null;
    owner: BudgetOwnerKind | null;
    /** Only the call's reserve took the account over its line: its cost. */
    reserveCostUsd?: number;
    /** Beside it: what was left of the budget, up to `budgetLinePercent` of it. */
    budgetLeftUsd?: number;
    budgetLinePercent?: number;
    /** The agent has no budget at all. */
    budgetZero?: true;
    /** Other calls held what the call needed until its wait ended. */
    budgetHeld?: true;
  }) => Promise<string>;
  /**
   * Keeps an open one of the session's own limits refused on the session,
   * where its attention reads it. Absent, the log alone.
   */
  recordSessionRefusal?: (refusal: {
    sessionId: string;
    attemptId: string;
    turnId: string | null;
    limit: SessionRefusedLimit;
  }) => Promise<string>;
};

export type ProviderExchanges = ReturnType<typeof providerExchangesOf>;

/**
 * The calls the egress proxy opens before calling upstream: an open, where
 * the session's budget and its account's are judged; a renewal of one still
 * streaming; a release of one the provider never billed; a cut of one sent
 * and ended before any answer, settled at once at an estimate.
 */
export function providerExchangesOf(deps: ProviderExchangeDeps) {
  const { ledger, logger } = deps;
  const unknownAttempt = () =>
    new WorkerGatewayError(404, "NOT_FOUND", "No such attempt of that session");
  const conflict = () =>
    new WorkerGatewayError(
      409,
      "IDEMPOTENCY_CONFLICT",
      "That exchange is another owner's or was opened with another reserve",
    );
  return {
    renew: (exchangeId: string) => ledger.renew(exchangeId),

    async release(call: ProviderExchangeCall): Promise<"released" | "settled"> {
      const released = await ledger.release(call);
      if (released === "unknown_attempt") throw unknownAttempt();
      if (released === "conflict") throw conflict();
      return released;
    },

    async cut(
      call: ProviderExchangeCall,
    ): Promise<"estimated" | "settled" | "released" | "gone"> {
      const cut = await ledger.cut(call);
      if (cut.outcome === "unknown_attempt") throw unknownAttempt();
      if (cut.outcome === "conflict") throw conflict();
      if (cut.outcome === "estimated") {
        // Money moved without a report, as the reconciler's settlement logs.
        logger.warn(
          "Provider exchange cut before its answer settled as estimated",
          {
            exchange_id: call.exchangeId,
            session_id: call.sessionId,
            attempt_id: call.attemptId,
            cost_usd: cut.costUsd,
          },
        );
      }
      return cut.outcome;
    },

    // The proxy calls upstream only on an open answered `open`. One that
    // `waitsForBudget` is told `held` while only other calls' holds are in
    // its way: nothing is held or recorded, and it opens the same exchange
    // again.
    async open(
      call: ProviderExchangeCall,
      title: boolean,
      waitsForBudget = false,
    ): Promise<"created" | "open" | "settled" | "released" | "held"> {
      const chosen = await deps.budgetOf?.({
        exchangeId: call.exchangeId,
        sessionId: call.sessionId,
        attemptId: call.attemptId,
        ...(title ? { title: true } : {}),
      });
      const budget = chosen?.choice;
      const opened = await ledger.open(
        budget === undefined ? call : { ...call, budget },
      );
      switch (opened.outcome) {
        case "created":
        case "open":
        case "settled":
        case "released":
          return opened.outcome;
        case "budget_exceeded": {
          if (waitsForBudget && opened.budgetHeld) return "held";
          logger.info("Provider exchange refused for the budget", {
            session_id: call.sessionId,
            attempt_id: call.attemptId,
            turn_id: chosen?.turnId ?? undefined,
            refused_by: opened.by,
            session_limit: opened.limit,
            budget_root_kind: budget?.rootKind,
            budget_account_id: opened.accountId ?? undefined,
            ...(opened.budgetHeld ? { budget_reason: "held" } : {}),
            ...refusedAmountFields(opened.amounts),
          });
          const refusal = exchangeBudgetRefusal(opened);
          if (refusal.keep === "session") {
            // The refusal stands whether or not its record lands.
            await deps
              .recordSessionRefusal?.({
                sessionId: call.sessionId,
                attemptId: call.attemptId,
                turnId: chosen?.turnId ?? null,
                limit: refusal.limit,
              })
              .then((result) =>
                logger.info("Session limit refusal kept", {
                  session_id: call.sessionId,
                  attempt_id: call.attemptId,
                  result,
                }),
              )
              .catch((error: unknown) =>
                logger.warn("Session limit refusal not recorded", {
                  session_id: call.sessionId,
                  attempt_id: call.attemptId,
                  error: error instanceof Error ? error.name : "error",
                }),
              );
            throw refusal.error;
          }
          // The refusal stands whether or not its record lands.
          await deps
            .recordAccountRefusal?.({
              sessionId: call.sessionId,
              attemptId: call.attemptId,
              turnId: chosen?.turnId ?? null,
              owner: refusal.owner,
              ...(refusal.reserveCostUsd === undefined
                ? {}
                : { reserveCostUsd: refusal.reserveCostUsd }),
              ...(refusal.budgetLeftUsd === undefined
                ? {}
                : {
                    budgetLeftUsd: refusal.budgetLeftUsd,
                    ...(budget && {
                      budgetLinePercent: budgetLinePercent(budget.rootKind),
                    }),
                  }),
              ...(refusal.budgetZero ? { budgetZero: true } : {}),
              ...(refusal.budgetHeld ? { budgetHeld: true } : {}),
            })
            .then((result) =>
              logger.info("Budget account refusal kept", {
                session_id: call.sessionId,
                attempt_id: call.attemptId,
                result,
              }),
            )
            .catch((error: unknown) =>
              logger.warn("Budget account refusal not recorded", {
                session_id: call.sessionId,
                attempt_id: call.attemptId,
                error: error instanceof Error ? error.name : "error",
              }),
            );
          throw refusal.error;
        }
        case "unknown_attempt":
          throw unknownAttempt();
        case "conflict":
          throw conflict();
      }
    },
  };
}
