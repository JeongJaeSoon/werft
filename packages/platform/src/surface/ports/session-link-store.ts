import type { UserLocale } from "@werft-ai/contracts";

/**
 * A Slack thread's session. Reserved before the session exists;
 * `sessionId` is null until `createSession`, keyed by the link's id, has
 * answered once.
 */
export type SessionLinkRecord = {
  id: string;
  workspaceId: string;
  installationId: string;
  surfaceBindingId: string;
  /** `formatSurfaceRef(channelId, threadId)`. */
  surfaceRef: string;
  channelId: string;
  /** The thread's root ts: `thread_ts ?? ts` of the message that opened it. */
  threadId: string;
  /** The message whose turn opens the session. */
  openedByTs: string;
  agentId: string;
  releaseId: string;
  sessionId: string | null;
  createdBy: string | null;
  revokedAt: Date | null;
};

export type SessionLinkReservation = Omit<
  SessionLinkRecord,
  "id" | "sessionId" | "revokedAt"
>;

export interface SessionLinkStore {
  /**
   * The thread's open link, live or revoked; null when it has none. Closed
   * links are the thread's history and not found.
   */
  find(
    installationId: string,
    surfaceRef: string,
  ): Promise<SessionLinkRecord | null>;
  /**
   * Takes the thread's open link in one transaction: the row this call
   * inserts, or, when another event already holds the thread, that row read
   * under lock. A closed link does not hold it.
   * `reserved` says which.
   */
  reserve(
    input: SessionLinkReservation,
  ): Promise<{ link: SessionLinkRecord; reserved: boolean }>;
  /**
   * The sessions of the thread's closed links, the history `find` skips.
   */
  closedSessions(installationId: string, surfaceRef: string): Promise<string[]>;
  /**
   * Fills the link's session once. A link that already names a session
   * keeps it; the answer is the row as it stands.
   */
  attachSession(linkId: string, sessionId: string): Promise<SessionLinkRecord>;
  /**
   * The session `createSession` made under the link's id, when it answered
   * but the link was never filled; null when it never made one.
   */
  openedSession(link: SessionLinkRecord): Promise<string | null>;
  /**
   * The turn a Slack message became in `sessionId`, found by the message
   * the turn records; null when it made none there.
   */
  slackTurn(
    sessionId: string,
    message: { teamId: string; channelId: string; ts: string },
  ): Promise<{ sequence: number; requesterId: string | null } | null>;
  /**
   * The cut-off turn a bare mention in the link's thread goes on from: the
   * session's last turn, as `last_turn_cut_off` reads it, while the session
   * is active; null for any other. `notice`: the post of the link's notice
   * of it and the language it is in, null until it is posted.
   */
  cutOffTurn(link: { id: string; sessionId: string }): Promise<{
    turnId: number;
    reason: string;
    notice: { ts: string; locale: UserLocale } | null;
  } | null>;
  /**
   * What a status of the link's work reads besides the session's detail,
   * read only once the detail was: whether the thread is muted, the turn the
   * work is on (when it started, and which run of its input it is: above 1
   * for the platform's own run again of a cut-off turn), when its last ended
   * turn ended, and whether its last turn is `interrupted` (of cut-off work,
   * one held after repeated shutdowns).
   */
  statusOf(link: { id: string; sessionId: string }): Promise<{
    muted: boolean;
    on: { startedAt: Date | null; run: number } | null;
    lastEndedAt: Date | null;
    lastInterrupted: boolean;
  }>;
  /**
   * Sets whether the link's thread is muted: while it is, the agent posts
   * nothing there but its cleanup's line, and its work and reading go on.
   * True when this changed it, its revision then one up; false when it was
   * so already.
   */
  setMuted(
    link: { id: string; sessionId: string },
    muted: boolean,
  ): Promise<boolean>;
  /**
   * Closes a DM thread's link to a session shown to more than its person, so
   * the thread's next message opens another; the session and its work go on.
   * True when the link is closed now, whoever closed it.
   */
  closeUnlessPrivate(link: { id: string; sessionId: string }): Promise<boolean>;
  /**
   * `held` while what reserved the link may still make its session;
   * `released` when a start that gave out was let go, the link gone; `free`
   * when another message may take the opening.
   */
  openingHold(link: SessionLinkRecord): Promise<"held" | "released" | "free">;
  /**
   * Hands the opening to another message while the link names no session;
   * the answer is the row as it stands.
   */
  reopen(linkId: string, openedByTs: string): Promise<SessionLinkRecord>;
}
