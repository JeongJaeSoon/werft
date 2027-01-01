import { conversationTurnEnded } from "../conversations/conversation-turns.ts";
import { settleDeadUnknownBudgetWith } from "../limits/budget-unknown.ts";
import {
  budgetChoiceOfCall,
  recordBudgetAccountRefusal,
  recordSessionLimitRefusal,
} from "../limits/exchange-budget.ts";
import { createProviderExchangeLedger as createProviderExchangeLedgerWith } from "../limits/provider-exchanges.ts";
import type { Database } from "../queries.ts";
import { attemptMayCallProvider } from "../sessions/attempt-may-call.ts";
import {
  settleAtHeldIn,
  settleEstimatedIn,
} from "../sessions/ended-attempt-exchanges.ts";

export * from "../limits/budget-accounts.ts";
export * from "../limits/budget-alerts.ts";
export * from "../limits/budget-unknown.ts";
export {
  topicCallInProgress,
  unknownPriceCallsIn,
} from "../limits/conversation-calls.ts";
export {
  budgetChoiceOfCall,
  recordBudgetAccountRefusal,
  recordInstallationHostsHeld,
  recordSessionLimitRefusal,
} from "../limits/exchange-budget.ts";
export { archiveModelCalls } from "../limits/model-call-archives.ts";
export { addUpModelCallDays } from "../limits/model-call-days.ts";
export * from "../limits/model-calls.ts";
export { movedCallsUnread } from "../limits/moved-call-readers.ts";
export {
  type ExpiredProviderExchange,
  PROVIDER_EXCHANGE_KEEP_DAYS,
  PROVIDER_EXCHANGE_LEASE_MS,
  reconcileProviderExchanges,
} from "../limits/provider-exchanges.ts";
export {
  createProviderRefusals,
  providerRefused,
} from "../limits/provider-refusals.ts";
export {
  type ProviderThrottleReport,
  recordProviderThrottle,
} from "../limits/provider-throttles.ts";

/** The exchange ledger, settling a call cut before its answer as the reconciler does. */
export const createProviderExchangeLedger = (
  db: Database,
  options: Omit<
    Parameters<typeof createProviderExchangeLedgerWith>[1],
    "settleEstimated" | "mayCall"
  >,
) =>
  createProviderExchangeLedgerWith(db, {
    ...options,
    mayCall: attemptMayCallProvider,
    settleEstimated: settleEstimatedIn,
  });

/** What an exchange's open holds its call on and keeps its refusal in. */
export const providerExchangeStores = (
  db: Database,
  options: Parameters<typeof createProviderExchangeLedger>[1],
) => ({
  ledger: createProviderExchangeLedger(db, options),
  budgetOf: (call: Parameters<typeof budgetChoiceOfCall>[1]) =>
    budgetChoiceOfCall(db, call),
  recordAccountRefusal: (
    refusal: Parameters<typeof recordBudgetAccountRefusal>[1],
  ) => recordBudgetAccountRefusal(db, refusal),
  recordSessionRefusal: (
    refusal: Parameters<typeof recordSessionLimitRefusal>[1],
  ) => recordSessionLimitRefusal(db, refusal),
});

/** The reconciler's settle of unknown reservations whose call can no longer run. */
export const settleDeadUnknownBudget = (
  db: Database,
  input: Parameters<typeof settleDeadUnknownBudgetWith>[2],
) =>
  settleDeadUnknownBudgetWith(
    db,
    { conversationTurnEnded, settleSessionCall: settleAtHeldIn },
    input,
  );
