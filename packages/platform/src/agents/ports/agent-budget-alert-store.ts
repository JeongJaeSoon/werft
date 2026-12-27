import type { AgentBudgetAlertLine } from "@werft-ai/contracts";

/** The line of its monthly budget an agent stands at now. */
export type AgentBudgetAlertRead = {
  agentId: string;
  agentName: string;
  line: AgentBudgetAlertLine;
  /** Its work stopped before the line: too little is left for one call. */
  short: boolean;
  /** YYYY-MM-DD, the month's first day. */
  periodStart: string;
  createdAt: Date;
};

export interface AgentBudgetAlertStore {
  /** The workspace's live agents at a line, one each, oldest first. */
  standing(workspaceId: string): Promise<AgentBudgetAlertRead[]>;
}
