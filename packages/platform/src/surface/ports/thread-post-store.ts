/** The call a post is made in: the session and attempt its grant names. */
export type ThreadPostCall = {
  sessionId: string;
  attemptId: string;
  requestId: string;
};

/**
 * Where an attached session posts, and that channel's place as its binding
 * last heard from Slack: what there is to ask Slack about again.
 */
export type ThreadPostTarget = {
  workspaceId: string;
  agentId: string;
  channelId: string;
  place: "internal" | "external" | "unconfirmed" | "stale";
};

/**
 * `duplicate`: the session posted this text to its thread before, and
 * nothing more goes. `undelivered`: the session posted this text before and
 * Slack never took it; a failed send is never sent again, so neither is
 * this. `not_attached`: the session is attached to no thread,
 * or its requester is gone. `fenced`: the attempt no longer runs the session.
 * `external`: another organization shares the thread's channel.
 * `unconfirmed`: Slack never said, or said too long ago, that none does.
 */
export type ThreadPostOutcome =
  | "posted"
  | "duplicate"
  | "undelivered"
  | "not_attached"
  | "fenced"
  | "external"
  | "unconfirmed";

/**
 * The posts of personal sessions attached to a Slack thread
 * (ThreadPersonalSession) to that thread. Where a post goes is read from the
 * session's attachment, never given: nothing a model writes picks a thread.
 */
export type ThreadPostStore = {
  /** Null when the session is attached to no thread. */
  target(sessionId: string): Promise<ThreadPostTarget | null>;
  /**
   * Posts `text` to the session's thread, once per session and text, with
   * its receipt in the same transaction. The channel's place is read again
   * inside it: only an `internal` one takes the post, and a refusal for the
   * place leaves a receipt of its own.
   */
  post(input: ThreadPostCall & { text: string }): Promise<ThreadPostOutcome>;
};
