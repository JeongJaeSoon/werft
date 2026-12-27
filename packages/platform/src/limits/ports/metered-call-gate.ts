import type { BudgetAccountId, BudgetRootKind } from "@werft-ai/contracts";
import type { PrefixedValueName } from "@werft-ai/system";
import type {
  CallNetwork,
  ModelRateBook,
  PricedBy,
  ProviderUsage,
} from "../model-prices.ts";
import type { BudgetAmount, BudgetRefusedAmounts } from "./budget-ledger.ts";

/** What priced a metered call; no call is given `fallback`. */
export type MeteredCallPricedBy = Exclude<PricedBy, "fallback">;

/**
 * Provider calls that serve no session, each held on a budget account and
 * granted to the proxy on a token its caller's own module issued. The worker
 * gateway is handed these when it is assembled and asks them by how a token
 * starts; it never learns whom a call serves.
 */
export type MeteredCalls = {
  gates: readonly MeteredCallGate[];
  /** The bound exchange's usage report, settled on the account once. */
  settle(input: {
    callId: string;
    exchangeId: string;
    usage: ProviderUsage;
    /**
     * `requestModel` is the one the call was issued for, which its request
     * names; `network` and the operator's `rates` its connection's, from
     * the connection's stored row.
     */
    priceFor(call: {
      unmetered: boolean;
      requestModel: string;
      network: CallNetwork;
      rates: ModelRateBook;
    }): {
      costUsd: number;
      convertedUsd?: number;
      pricedBy: MeteredCallPricedBy;
    };
  }): Promise<MeteredCallSettle>;
};

export type MeteredCallGate = {
  /** Which token this gate answers for. */
  tokenName: PrefixedValueName;
  /**
   * The connection a grant on the token would go out on, read with nothing
   * bound, counted or reserved: null for a token no grant would take. Asked
   * first, so that an upstream refused there leaves the token as it was.
   */
  peek(token: string): Promise<{ connectionId: string } | null>;
  /**
   * The proxy's grant question. The first one binds the token's call to its
   * exchange; the same exchange asks again while the call lasts.
   */
  authorize(input: {
    token: string;
    exchangeId: string;
    /** The asker waits while other calls hold the budget, and asks again. */
    waitsForBudget?: boolean;
    /**
     * What one call holds when the gate reserves it at grant time; null when
     * its connection is not one this API serves, or its release a runtime
     * this build does not run.
     */
    reserveFor(call: {
      connectionId: string;
      model: string;
      maxTokens: number;
      maxRequestBytes: number;
      /** The stored runtime snapshot of the call's release, as read. */
      releaseSnapshot?: unknown;
    }): {
      reserve: BudgetAmount;
      unmetered: boolean;
      pricedBy: MeteredCallPricedBy;
    } | null;
  }): Promise<MeteredCallAuthorization>;
};

export type MeteredCallAuthorization =
  | {
      outcome: "ok";
      callId: string;
      connectionId: string;
      path: string;
      model: string;
      maxTokens: number;
      maxRequestBytes: number;
    }
  | MeteredCallRefused
  | MeteredCallHeld
  // The permit's connection is gone from this API's catalog.
  | { outcome: "unavailable" }
  // Unknown, expired, used up, or the exchange is another call's.
  | { outcome: "invalid_token" };

/**
 * What a `waitsForBudget` asker is told while only other calls' holds are in
 * the call's way: nothing was reserved, and it asks again.
 */
export type MeteredCallHeld = { outcome: "budget_held"; permitId: string };

/**
 * A call refused on a permit good for several calls: nothing was reserved,
 * and the permit keeps why. The authorizer logs it and refuses the request.
 */
export type MeteredCallRefused =
  | {
      outcome: "refused";
      permitId: string;
      rootKind: BudgetRootKind;
      accountId: BudgetAccountId | null;
      // The account's limit, an agent's budget of 0, or a model of unknown price.
      by: "budget" | "budget_zero" | "unknown_price_tokens";
      // Other calls hold what this one needs: it fits once they end.
      held?: true;
      // The sums the limit judged it on, for the log.
      amounts?: BudgetRefusedAmounts;
    }
  // One of the call's keys already has its limit of calls in progress.
  | {
      outcome: "concurrency_limited";
      permitId: string;
      limit: string;
      inProgress: number;
      // How many of those are of unknown end.
      unknown: number;
    }
  // The permit had made as many calls as it may.
  | { outcome: "count_limited"; permitId: string };

export type MeteredCallSettle =
  | {
      outcome: "settled" | "already_settled";
      costUsd: number;
      // The reservation was on an unmetered connection, so nothing was priced.
      unmetered: boolean;
      // The model the call was issued for.
      model: string;
      // What settled it as stored; null on a call an older image settled.
      pricedBy: MeteredCallPricedBy | null;
      // With a null `pricedBy`, the operator's rates on the call's connection
      // as it is now, which the answer is read again by.
      rates?: ModelRateBook;
    }
  | { outcome: "unknown_call" }
  // Another exchange's call, or the same exchange reported other usage.
  | { outcome: "conflict" };
