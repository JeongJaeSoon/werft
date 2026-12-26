import type {
  BudgetAccountId,
  BudgetOwnerKind,
  SessionRefusedLimit,
} from "@werft-ai/contracts";
import type { BudgetChoice } from "../budget-accounts.ts";
import type { CallNetwork, ModelRateBook, ProviderUsage } from "../index.ts";
import type { BudgetRefusedAmounts } from "./budget-ledger.ts";

/**
 * The ledger of provider calls the egress proxy opened before calling
 * upstream and that no usage report has settled yet. An open is where
 * a session's budget is judged with every call still in flight counted, and
 * the budget account it names, if any, in the same transaction: the call is
 * held on both or on neither. A usage report settles both, a release
 * frees both.
 */
export interface ProviderExchangeLedger {
  open(input: ProviderExchangeInput): Promise<ProviderExchangeOpenResult>;
  /** Extends a row that exists; never inserts one. */
  renew(exchangeId: string): Promise<"open" | "gone">;
  /** A call the provider did not bill: its reserve stops counting. */
  release(input: ProviderExchangeInput): Promise<ProviderExchangeReleaseResult>;
  /**
   * A call cut off after its request was sent and before any answer came:
   * settled at once at the estimate endedAttemptSettlement makes of the
   * reserve the open stored, never of the one sent here.
   */
  cut(input: ProviderExchangeInput): Promise<ProviderExchangeCutResult>;
}

export type ProviderExchangeInput = {
  exchangeId: string;
  sessionId: string;
  attemptId: string;
  reserve: ProviderUsage;
  /**
   * The account the open also holds the call on, priced as the session's
   * judge prices it. Absent: the session's limit alone, as before accounts.
   * A release ignores it and frees what the open held.
   */
  budget?: BudgetChoice;
};

/**
 * What one session holds when a call asks to open: its stored spend, how
 * many of its settled calls are marked as of unknown price (any refuses a
 * metered session's next call, whatever tokens it reported), and the
 * reserves of its unreleased rows with the new call's among them.
 */
export type HeldSpend = {
  costUsd: number;
  providerTokens: number;
  unknownPriceCalls: number;
  /** The operator's word on the new call's model: it costs nothing. */
  unmetered: boolean;
  /** The session's connection's network, as its stored row says. */
  network: CallNetwork;
  /** The operator's rates on the session's connection, as its row says now. */
  rates?: ModelRateBook;
  /**
   * Each with the word its call opened under; one without, the new call's,
   * takes `unmetered`.
   */
  reserves: readonly (ProviderUsage & { unmetered?: boolean })[];
};

export type ProviderExchangeOpenResult =
  // `created`: a new row. `open`: the same open again, its lease extended.
  | { outcome: "created" | "open" }
  // A usage report for this exchange, from the same owner, is already in.
  | { outcome: "settled" }
  // Released before this open arrived: nothing counts it.
  | { outcome: "released" }
  // The session's spend, or the account's, with this call's reserve reaches
  // a limit, or the session calls no model of unknown price: nothing is
  // held on either. `by` names which, for the log.
  | {
      outcome: "budget_exceeded";
      by: "session" | "account";
      // Which of the session's limits refused it; by the account, absent.
      limit?: SessionRefusedLimit;
      // The account that refused; null for the session, or for the agent's
      // own work with no agent to charge.
      accountId: BudgetAccountId | null;
      // Whose account refused; null for the session, and for the agent's
      // own work with no agent to charge.
      owner: BudgetOwnerKind | null;
      // By the account: the call's reserved cost when only that reserve
      // took it over its line, not what it spent. Absent otherwise.
      reserveCostUsd?: number;
      // Beside it: what was left of the budget under that line.
      budgetLeftUsd?: number;
      // By the account: the agent's budget is 0, so no month lifts it.
      budgetZero?: true;
      // By the account: it fits once other calls give back what they hold.
      budgetHeld?: true;
      // By the account: the sums it was judged on, for the log.
      amounts?: BudgetRefusedAmounts;
    }
  // No attempt of that session that may make a call now.
  | { outcome: "unknown_attempt" }
  // The id is another owner's, or the same id came with another reserve or
  // another account.
  | { outcome: "conflict" };

export type ProviderExchangeCutResult =
  // Settled now at the estimate.
  | { outcome: "estimated"; costUsd: number }
  // Already reported or settled: what came first decides what it cost.
  | { outcome: "settled" }
  // Released first: the provider never billed it.
  | { outcome: "released" }
  // No open row of this exchange: nothing was held, nothing is charged.
  | { outcome: "gone" }
  // No such attempt of that session.
  | { outcome: "unknown_attempt" }
  // The row or the report is another owner's.
  | { outcome: "conflict" };

export type ProviderExchangeReleaseResult =
  | "released"
  // Already reported: the report, not the release, decides what it cost.
  | "settled"
  | "unknown_attempt"
  | "conflict";
