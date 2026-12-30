import type {
  AccountNoticeItem,
  AgentId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/**
 * What Slack asked one person about an account of an MCP server, still theirs
 * to do: to use it, to connect it, or to connect it again.
 */
export type AccountNotice = {
  /** The question's own id for one with `answers`. */
  id: string;
  need: AccountNoticeItem["need"];
  /** The account they can connect; null for one that someone else can. */
  account: AccountNoticeItem["account"];
  answers: AccountNoticeItem["answers"];
  serverName: string;
  sessionId: SessionId;
  sessionTitle: string | null;
  agentId: AgentId;
  /** Null for an agent the person is not told of by name. */
  agentName: string | null;
  channelId: string;
  threadTs: string;
  askedAt: Date;
  /** Until when the work waits; null for a question open until answered. */
  expiresAt: Date | null;
};

export type AccountNoticeStore = {
  /**
   * The notices that still stand, by the same rule as their posts
   * (`STANDING_RULES`), oldest first, of the sessions `viewer` sees.
   */
  list(of: {
    workspaceId: WorkspaceId;
    userId: UserId;
    viewer: SessionViewer;
    agentId?: string;
    limit: number;
  }): Promise<AccountNotice[]>;
};
