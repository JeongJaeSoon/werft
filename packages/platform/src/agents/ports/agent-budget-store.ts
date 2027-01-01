import type { PaginationQuery } from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** An agent's monthly budget in dollars; 0 takes no call from anyone. */
export type AgentBudgetLimitValue = { costUsd: number };

/** The agent's account this month, as the budget ledger keeps it. */
export type AgentBudgetUsage = {
  /** YYYY-MM-DD, the month's first day in `timeZone`. */
  periodStart: string;
  /** The installation's budget time zone that cut this month. */
  timeZone: string;
  estimatedCallCount: number;
  costUsd: {
    /** What the budget is held to: billed and converted together. */
    spent: number;
    /** The part of `spent` no provider bills, at list price. */
    converted: number;
    /** Any agent of the workspace has `converted` this month. */
    convertedInWorkspace: boolean;
    reserved: number;
    /** No call gets through now, nor once the running ones end. */
    stopped: boolean;
    /** Stopped with some of it left: no call fits in that. */
    short: boolean;
  };
  tokens: { spent: number; reserved: number };
};

/** The limit and its opaque revision; null revision: never saved. */
export type AgentBudgetLimitRead = {
  limit: AgentBudgetLimitValue;
  revision: string | null;
};

/** The limit with the account it is held against. */
export type AgentBudgetRead = AgentBudgetLimitRead & {
  usage: AgentBudgetUsage;
  /** The active release's model when nothing prices it. */
  unpricedModel: string | null;
  /** What a turn's call on that model reserves; null when nothing prices it. */
  turnCallUsd: number | null;
};

/** One agent of the workspace's list, read as `get` reads it. */
export type ListedAgentBudget = AgentBudgetRead & {
  id: string;
  name: string;
  /** The managing team; null when it is archived. */
  team: { id: string; name: string } | null;
  /** What was charged each day, oldest first, days with no charge left out. */
  days: { date: string; costUsd: number; tokens: number }[];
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
  get(workspaceId: string, agentId: string): Promise<AgentBudgetRead | null>;
  /**
   * One page by name, then id, of the workspace's agents not deleted; a
   * malformed cursor throws InvalidCursorError.
   */
  list(
    workspaceId: string,
    query: PaginationQuery,
  ): Promise<{ items: ListedAgentBudget[]; nextCursor: string | null }>;
  /**
   * With `expectedRevision` (null: no row was read), only that revision is
   * replaced. The acting person's right is read again under the agent's lock.
   */
  set(input: {
    workspaceId: string;
    agentId: string;
    principal: Principal;
    receiptId: string;
    limit: AgentBudgetLimitValue;
    expectedRevision?: string | null;
  }): Promise<SetAgentBudgetLimitResult>;
}
