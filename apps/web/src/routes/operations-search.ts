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
  /** The tool whose calls are open. */
  readonly tool?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

/** The last 24 hours, which only the cost and tool tabs read. */
const lastDay = (search: Record<string, unknown>) =>
  Number(search.days) === 1 ? { days: 1 as const } : {};

export interface OperationsUsageSearch extends OperationsSearch {
  readonly team_id?: string | undefined;
  readonly agent_id?: string | undefined;
  readonly by?: UsageSplit;
}

export function operationsUsageSearch(
  search: Record<string, unknown>,
): OperationsUsageSearch {
  const id = (value: unknown) =>
    typeof value === "string" && UUID.test(value) ? value : undefined;
  const teamId = id(search.team_id);
  const agentId = id(search.agent_id);
  const by = USAGE_SPLITS.find((split) => split === search.by);
  return {
    ...operationsSearch(search),
    ...lastDay(search),
    ...(teamId ? { team_id: teamId } : {}),
    ...(agentId ? { agent_id: agentId } : {}),
    ...(by ? { by } : {}),
  };
}

export function operationsToolsSearch(
  search: Record<string, unknown>,
): OperationsToolsSearch {
  return {
    ...operationsSearch(search),
    ...lastDay(search),
    ...(typeof search.agent_id === "string" && UUID.test(search.agent_id)
      ? { agent_id: search.agent_id }
      : {}),
    ...(typeof search.tool === "string" && search.tool !== ""
      ? { tool: search.tool }
      : {}),
  };
}
