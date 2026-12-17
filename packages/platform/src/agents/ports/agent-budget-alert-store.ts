import type { AgentBudgetAlertLine } from "@werft-ai/contracts";

/** One line of an agent's budget its account month reached. */
export type AgentBudgetAlertRead = {
  agentId: string;
  agentName: string;
  line: AgentBudgetAlertLine;
  /** YYYY-MM-DD, the month's first day. */
  periodStart: string;
  createdAt: Date;
};

export interface AgentBudgetAlertStore {
  /** This month's alerts of the workspace's live agents, oldest first. */
  thisMonth(workspaceId: string): Promise<AgentBudgetAlertRead[]>;
}
