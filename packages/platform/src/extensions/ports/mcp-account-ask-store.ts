import type {
  AgentId,
  McpAskChoice,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";

/**
 * How long work waits for a person to connect an account. A question that needs
 * only their answer stays open until it has one.
 */
export const MCP_ACCOUNT_ASK_OPEN_FOR_MS = 24 * 60 * 60 * 1000;

/** Why work its person allowed did not begin: for good, or for now. */
export type OwnWorkNotStarted = "refused" | "failed";

/** A question as a pressof one of its buttons is judged against it. */
export type McpAccountAskForPress = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  /** The MCP server's name as it is now. */
  serverName: string;
  requesterUserId: UserId;
  /** The thread it was asked in; null for one asked on the web. */
  slack: {
    requesterSlackUserId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
  } | null;
  offered: readonly McpAskChoice[];
  /** The turn's requester as its row holds it; null for one not a person. */
  turnRequesterUserId: UserId | null;
  /**
   * `expired`: its time ran out by the database's clock before a choice, or
   * it was never asked.
   */
  standing: "open" | "chosen" | "expired";
};

/**
 * The questions to one turn's requester alone, where the turn was asked, about
 * using their own account of an MCP server.
 */
export type McpAccountAskStore = {
  forPress(id: string): Promise<McpAccountAskForPress | null>;
  /**
   * Takes one choice, once, while the question is open and its time has not
   * run out; false when it was not taken.
   */
  choose(input: { id: string; choice: McpAskChoice }): Promise<boolean>;
};
