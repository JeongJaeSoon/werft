import type { WorkspaceRole } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** An agent's monthly budget in dollars; 0 takes no call from anyone. */
export type AgentBudgetLimitValue = { costUsd: number };

/** The agent's account this month, as the budget ledger keeps it. */
export type AgentBudgetUsage = {
  /** YYYY-MM-DD, the month's first day in `timeZone`. */
  periodStart: string;
  /** The installation's budget time zone that cut this month. */
  timeZone: string;
  agentStopPercent: number;
  estimatedCallCount: number;
  costUsd: {
    /** What the budget is held to: billed and converted together. */
    spent: number;
    /** The part of `spent` no provider bills, at list price. */
    converted: number;
    reserved: number;
    /** The agent's own work is refused now. */
    agentStopped: boolean;
    /** Every call is refused now. */
    stopped: boolean;
  };
  tokens: { spent: number; reserved: number };
};

/** The limit and its opaque revision; null revision: never saved. */
export type AgentBudgetLimitRead = {
  limit: AgentBudgetLimitValue;
  revision: string | null;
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
   * A live agent's limit, 0 when none was saved, and its account this month;
   * null: no such agent in the workspace.
   */
  get(
    workspaceId: string,
    agentId: string,
  ): Promise<
    | (AgentBudgetLimitRead & {
        usage: AgentBudgetUsage;
        /** The active release's model when nothing prices it. */
        unpricedModel: string | null;
      })
    | null
  >;
  /**
   * With `expectedRevision` (null: no row was read), only that revision is
   * replaced. The acting person's right is read again under the agent's lock:
   * one of `managerRoles`, or the agent's admin when `agentAdmins`.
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
