import type { UsageSummaryScope } from "@werft-ai/contracts";
import {
  USAGE_PERIODS,
  USAGE_SPLITS,
  type UsagePeriod,
  type UsageSplit,
} from "@werft-ai/react/components";

/** The seats chart on /operations, for the figures that link to it. */
export const SEATS_ID = "seats";

export interface OperationsSearch {
  readonly scope?: UsageSummaryScope;
  readonly days?: UsagePeriod;
}

// `| undefined` lets a pick be unset by spreading; the router leaves it out.
export interface OperationsToolsSearch extends OperationsSearch {
  readonly agent_id?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id as an address names it, or undefined for anything else. */
export const idParam = (value: unknown): string | undefined =>
  typeof value === "string" && UUID.test(value) ? value : undefined;

export function operationsSearch(
  search: Record<string, unknown>,
): OperationsSearch {
  const days = USAGE_PERIODS.find((n) => n === Number(search.days));
  return {
    ...(search.scope === "me" || search.scope === "installation"
      ? { scope: search.scope }
      : {}),
    ...(days ? { days } : {}),
  };
}

export interface OperationsUsageSearch extends OperationsSearch {
  readonly team_id?: string | undefined;
  readonly agent_id?: string | undefined;
  readonly by?: UsageSplit;
}

export function operationsUsageSearch(
  search: Record<string, unknown>,
): OperationsUsageSearch {
  const teamId = idParam(search.team_id);
  const agentId = idParam(search.agent_id);
  const by = USAGE_SPLITS.find((split) => split === search.by);
  return {
    ...operationsSearch(search),
    // Only this tab reads the last 24 hours.
    ...(Number(search.days) === 1 ? { days: 1 as const } : {}),
    ...(teamId ? { team_id: teamId } : {}),
    ...(agentId ? { agent_id: agentId } : {}),
    ...(by ? { by } : {}),
  };
}

export function operationsToolsSearch(
  search: Record<string, unknown>,
): OperationsToolsSearch {
  const agentId = idParam(search.agent_id);
  return {
    ...operationsSearch(search),
    ...(agentId ? { agent_id: agentId } : {}),
  };
}
