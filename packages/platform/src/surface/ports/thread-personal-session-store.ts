import type {
  AgentId,
  SessionId,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";

/**
 * How an attached personal session's posts reach its thread: as they are,
 * or after its requester reviews them. Changes only from `allow` to `review`.
 */
export const THREAD_POST_MODES = ["allow", "review"] as const;
export type ThreadPostMode = (typeof THREAD_POST_MODES)[number];

/**
 * A personal session attached to the Slack thread it was asked from, for its
 * requester alone. It has no session link: the thread's one open link is the
 * thread session's, and a link would send its answers and cards to the thread.
 */
export type ThreadPersonalSession = {
  sessionId: SessionId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  installationId: string;
  channelId: string;
  /** The thread's root ts. */
  threadTs: string;
  /** The session's owner; their Slack id is read from linked_accounts. */
  requesterUserId: UserId;
  postMode: ThreadPostMode;
};

export type ThreadPersonalSessionStore = {
  /**
   * Attaches the session to the thread for its requester. A thread and
   * person have one attached session: returns that one, which is the given
   * session or one attached before, whose post mode stays. Null when the
   * given session is attached to another thread or person.
   */
  attach(input: ThreadPersonalSession): Promise<SessionId | null>;
  forSession(sessionId: SessionId): Promise<ThreadPersonalSession | null>;
  /** Sets the post mode to `review`; false when the session is not attached. */
  stricten(sessionId: SessionId): Promise<boolean>;
};
