import { TURN_MAX_REQUEST_BYTES, TURN_MAX_TOKENS } from "@werft-ai/contracts";
import {
  type AgentBudgetRead,
  admitsBudgetReserve,
  type BudgetHeld,
  type BudgetLimit,
  type ModelRateBook,
  meteredCallReserve,
  storedModelRates,
} from "@werft-ai/platform";
import { and, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import {
  agentReleases,
  agents,
  budgetReservations,
  providerConnections,
} from "../schema.ts";

/** The model an agent runs on now, none before it has one, and the operator's rates on its connection. */
export type AgentModel = { model: string | null; rates: ModelRateBook | null };

const turnCallReserve = (model: string, rates: ModelRateBook | null) =>
  meteredCallReserve(
    {
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
    },
    rates ?? undefined,
  );

/** What an agent's budget read says of the model it runs on. */
export function modelPriceOf({
  model,
  rates,
}: AgentModel): Pick<AgentBudgetRead, "unpricedModel" | "turnCallUsd"> {
  if (model === null) return { unpricedModel: null, turnCallUsd: null };
  const { costUsd, pricedBy } = turnCallReserve(model, rates);
  return pricedBy === "unknown"
    ? { unpricedModel: model, turnCallUsd: null }
    : { unpricedModel: null, turnCallUsd: costUsd };
}

/**
 * Whether a turn's call on the model the agent runs on now fits in its budget
 * beside `held`, where running calls are left out since what they hold comes
 * back. An agent with no model makes none.
 */
export function turnCallFits(
  { model, rates }: AgentModel,
  budget: { limit: BudgetLimit | null; held: BudgetHeld | null },
): boolean {
  if (model === null) return false;
  const { costUsd, tokens } = turnCallReserve(model, rates);
  return admitsBudgetReserve({
    ...budget,
    rootKind: "user",
    reserve: { costUsd, tokens },
  });
}

/** The operator's rates on the connection row `id` names as it is now. */
export function connectionRatesColumn(id: SQL) {
  return sql<unknown>`(SELECT ${providerConnections.billingOverrides} FROM ${providerConnections} WHERE ${providerConnections.id} = ${id})`.mapWith(
    storedModelRates,
  );
}

/** AgentModel of the agent `agentId`, as columns. */
export function agentModelColumns(agentId: SQL) {
  const ofRelease = (column: SQL) =>
    sql<string | null>`(SELECT ${column} FROM ${agents} run
      JOIN ${agentReleases} rel ON rel.id = run.active_release_id
        AND rel.agent_id = run.id
      WHERE run.id = ${agentId})`;
  return {
    model: ofRelease(sql`rel.runtime_config_snapshot->>'model'`),
    rates: connectionRatesColumn(ofRelease(sql`rel.connection_id`)),
  };
}

/** An account's reservations whose calls' ends are unknown. */
export const unknownHeldOn = (accountId: SQL) =>
  and(
    eq(budgetReservations.accountId, accountId),
    eq(budgetReservations.state, "reserved"),
    isNotNull(budgetReservations.unknownAt),
  );

/** What those hold, in USD. */
export const unknownHeldUsd = (accountId: SQL) =>
  sql<number>`(
    SELECT coalesce(sum(${budgetReservations.costUsd}), 0)
    FROM ${budgetReservations}
    WHERE ${unknownHeldOn(accountId)})`.mapWith(Number);
