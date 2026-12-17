import type { PaginationQuery, WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** An agent's monthly budget limit; an unset part limits nothing. */
export type AgentBudgetLimitValue = {
  costUsd: number | null;
  tokens: number | null;
};

/** One part of the agent's account this month; the stops are null without a limit. */
export type AgentBudgetPartUsage = {
  spent: number;
  reserved: number;
  /** The agent's own work is refused now. */
  agentStopped: boolean | null;
  /** Every call is refused now. */
  stopped: boolean | null;
};

/** The agent's account this month, as the budget ledger keeps it. */
export type AgentBudgetUsage = {
  /** YYYY-MM-DD, the month's first day in `timeZone`. */
  periodStart: string;
  /** The installation's budget time zone that cut this month. */
  timeZone: string;
  agentStopPercent: number;
  estimatedCallCount: number;
  costUsd: AgentBudgetPartUsage;
  tokens: AgentBudgetPartUsage;
};

/** The limit and its opaque revision; null revision: no limit row. */
export type AgentBudgetLimitRead = {
  limit: AgentBudgetLimitValue;
  revision: string | null;
};

/** What the agent's account was charged on one day of the month. */
export type AgentBudgetDay = { date: string; costUsd: number; tokens: number };

/** An agent's budget as `get` reads it, with its name, team and days. */
export type AgentBudget = AgentBudgetLimitRead & {
  id: string;
  name: string;
  /** The managing team; null when it is archived. */
  team: { id: string; name: string } | null;
  usage: AgentBudgetUsage;
  /** Oldest first, days with no charge left out. */
  days: AgentBudgetDay[];
};

/**
 * `unchanged`: the limit already was this; no receipt. `revision_conflict`:
 * the revision now is not the expected one; nothing is written.
 */
export type SetAgentBudgetLimitResult =
  | ({ outcome: "set" | "unchanged" } & AgentBudgetLimitRead)
  | {
      outcome:
        | "not_found"
        | "actor_inactive"
        | "outranked"
        | "revision_conflict";
    };

export interface AgentBudgetStore {
  /**
   * A live agent's limit, both parts null when it has none, and its account
   * this month; null: no such agent in the workspace.
   */
  get(
    workspaceId: string,
    agentId: string,
  ): Promise<(AgentBudgetLimitRead & { usage: AgentBudgetUsage }) | null>;
  /**
   * One page by name, then id, of the workspace's agents not deleted; a
   * malformed cursor throws InvalidCursorError.
   */
  list(
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<{ items: AgentBudget[]; nextCursor: string | null }>;
  /**
   * Neither part set takes the agent's limit off. With `expectedRevision`
   * (null: no row was read), only that revision is replaced. The acting
   * person's right is read again under the agent's lock: one of
   * `managerRoles`, or the agent's admin when `agentAdmins`.
   */
  set(input: {
    workspaceId: string;
    agentId: string;
    principal: Principal;
    managerRoles: readonly WorkspaceRole[];
    agentAdmins: boolean;
    receiptId: string;
    limit: AgentBudgetLimitValue;
    expectedRevision?: string | null;
  }): Promise<SetAgentBudgetLimitResult>;
}
