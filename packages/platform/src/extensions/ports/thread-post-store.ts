/**
 * How an attached personal session's posts reach its thread: as they are,
 * or after its requester reviews them. Changes only from `allow` to `review`.
 */
export const THREAD_POST_MODES = ["allow", "review"] as const;
export type ThreadPostMode = (typeof THREAD_POST_MODES)[number];

type OfChannel = [workspaceId: string, agentId: string, channelId: string];

/**
 * Has the channel provider asked again about a post's channel; what it says
 * is kept where the store reads it.
 */
export type ThreadPostChannels = {
  /** Whether another organization shares it. */
  sharing: { sharingOf(...channel: OfChannel): Promise<unknown> };
  /** Whether a guest is in it. */
  guests: { guestsIn(...channel: OfChannel): Promise<unknown> };
};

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
 * `unreviewed`: the session posts after its requester's review now, and the
 * attempt's engine listed the tool when it did not, so nobody was asked
 * about this call.
 */
export type ThreadPostOutcome =
  | "posted"
  | "duplicate"
  | "undelivered"
  | "not_attached"
  | "fenced"
  | "external"
  | "unconfirmed"
  | "unreviewed";

/**
 * The posts of personal sessions attached to a Slack thread
 * (ThreadPersonalSession) to that thread. Where a post goes is read from the
 * session's attachment, never given: nothing a model writes picks a thread.
 */
export type ThreadPostStore = {
  /** Null when the session is attached to no thread. */
  target(sessionId: string): Promise<ThreadPostTarget | null>;
  /**
   * How the session posts now (`personalPostMode`), as the tool is listed to
   * the attempt's engine: `review` has the entry marked so a person approves
   * each call. An attempt listed it as `allow` is kept, for `post` to hold
   * its calls to. `review` too for a session attached to no thread and an
   * attempt that no longer holds the session, neither of which is kept.
   */
  listed(call: Omit<ThreadPostCall, "requestId">): Promise<ThreadPostMode>;
  /**
   * Posts `text` to the session's thread, once per session and text, with
   * its receipt in the same transaction. The channel's place is read again
   * inside it: only an `internal` one takes the post, and a refusal for the
   * place leaves a receipt of its own. So is the way the session posts: an
   * attempt listed the tool as `allow` posts nothing once it is `review`
   * (`unreviewed`). That refusal leaves its receipt and one line to the
   * requester alone, which holds nothing of the text, and asks that the
   * attempt's engine be started again before the session's next turn.
   */
  post(input: ThreadPostCall & { text: string }): Promise<ThreadPostOutcome>;
};
