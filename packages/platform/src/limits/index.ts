// The entrance other platform domains import (A2 in tests/architecture.test.ts):
// only the names other domains use, not a barrel over the directory.

export {
  agentWorkBudget,
  type BudgetChoice,
  type BudgetRoot,
  budgetTakesWork,
  microsOf,
} from "./budget-accounts.ts";
export {
  budgetExceeded,
  DEFAULT_EXECUTION_SEATS,
  type ExecutionSeats,
  InstallationConfigUnavailableError,
  type InstallationLimits,
  limitsReached,
  MAX_PROVIDER_RETRIES,
  MAX_TURN_SECONDS_CEILING,
  readSetting,
  type SessionBudget,
  type SessionLimits,
  type SessionSpend,
  type Setting,
  STORAGE_ACCOUNTED_CONTENT,
  sessionBudgetOf,
  TURN_TIME_SECONDS,
} from "./installation-limits.ts";
export {
  createLimitsService,
  decimalUsd,
  requireInstallationReader,
} from "./limits-service.ts";
export {
  meteredCallReserve,
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
  turnCallUsdOf,
} from "./metered-calls.ts";
export { listModelPrices } from "./model-price-list.ts";
export {
  type CallNetwork,
  chargedOn,
  chargeSettledUsage,
  hasListPrice,
  type ModelBilling,
  type ModelBillingBasis,
  type ModelRateBook,
  modelBillingOf,
  modelBillingRefusal,
  modelHasPrice,
  operatorUnmetered,
  PRICE_VERSION,
  type PricedBy,
  type ProviderUsage,
  paidModelsZeroed,
  priceJudgmentUsage,
  priceVersionOf,
  storedModelBillings,
  storedModelRates,
} from "./model-prices.ts";
export { WEB_SEARCH_MICRO_USD } from "./model-prices-claude.ts";
export type {
  BudgetAmount,
  BudgetRefusedAmounts,
} from "./ports/budget-ledger.ts";
export type { LimitsReader } from "./ports/limits-reader.ts";
export type {
  MeteredCallAuthorization,
  MeteredCallGate,
  MeteredCallHeld,
  MeteredCallPricedBy,
  MeteredCallRefused,
  MeteredCallSettle,
  MeteredCalls,
} from "./ports/metered-call-gate.ts";
export type {
  ProviderExchangeInput,
  ProviderExchangeLedger,
  ProviderExchangeOpenResult,
} from "./ports/provider-exchange-ledger.ts";
export type { ProviderCallGrade } from "./provider-call-grade.ts";
