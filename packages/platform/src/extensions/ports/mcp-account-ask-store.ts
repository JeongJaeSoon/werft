import type {
  AgentId,
  McpAskChoice,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";

/** How long a question about which account to try a server with stays open. */
export const MCP_ACCOUNT_ASK_OPEN_FOR_MS = 24 * 60 * 60 * 1000;

/**
 * A question to one turn's requester alone, in the Slack thread the turn
 * answered in, about which account to try an MCP server with again.
 */
export type McpAccountAskOpen = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  serverId: string;
  sessionId: SessionId;
  /** The turn's public id: its place in the session. */
  turn: number;
  requesterUserId: UserId;
  requesterSlackUserId: string;
  slack: { teamId: string; channelId: string; threadTs: string };
  /** The buttons its card shows: only the accounts the requester can use. */
  offered: readonly McpAskChoice[];
};

/** A question as a press of one of its buttons is judged against it. */
export type McpAccountAskForPress = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  requesterUserId: UserId;
  requesterSlackUserId: string;
  slack: { teamId: string; channelId: string; threadTs: string };
  offered: readonly McpAskChoice[];
  /** The turn's requester as its row holds it; null for one not a person. */
  turnRequesterUserId: UserId | null;
  /** `expired`: still open, its time ran out by the database's clock. */
  standing: "open" | "chosen" | "expired";
};

export type McpAccountAskStore = {
  /** The new question's id, which its buttons carry. */
  open(input: McpAccountAskOpen): Promise<string>;
  forPress(id: string): Promise<McpAccountAskForPress | null>;
  /**
   * Takes one choice, once, while the question is open and its time has not
   * run out; false when it was not taken.
   */
  choose(input: {
    id: string;
    choice: McpAskChoice;
    remember: boolean;
  }): Promise<boolean>;
};
