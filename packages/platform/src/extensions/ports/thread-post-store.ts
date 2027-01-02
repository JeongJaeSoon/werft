/**
 * What the thread's attachment has kept: whether an earlier release was to
 * post without its requester reading first (`allow`). Every post is read
 * first now, whichever is kept, and only `review` is written.
 */
export const THREAD_POST_MODES = ["allow", "review"] as const;
export type ThreadPostMode = (typeof THREAD_POST_MODES)[number];

type OfChannel = [workspaceId: string, agentId: string, channelId: string];

/**
 * Has the channel provider asked again whether another organization shares a
 * post's channel; what it says is kept where the store reads it.
 */
export type ThreadPostChannels = {
  sharing: { sharingOf(...channel: OfChannel): Promise<unknown> };
};

/** The call a post is made in: the session and attempt its grant names. */
export type ThreadPostCall = {
  sessionId: string;
  attemptId: string;
  requestId: string;
};

/**
 * Where an attached session posts, and that place as its channels' bindings
 * last heard from Slack: what there is to ask Slack about again.
 */
export type ThreadPostTarget = {
  workspaceId: string;
  agentId: string;
  /** The thread's channel; null for a session of the web alone. */
  channelId: string | null;
  /** It goes to the session on the web its work was asked in. */
  onWeb: boolean;
  place: "internal" | "external" | "unconfirmed" | "stale";
};

/**
 * `posted`: the text is queued for the thread. `duplicate`: the session
 * posted this text to its thread before, and nothing more goes.
 * `undelivered`: the session posted this text before and it never got to the
 * thread; one that surely never got to Slack goes again once its requester
 * approves the text anew, and one an emergency stop ended also from a later
 * turn, where posts need no approval. `unsure`: the session posted this text before and
 * Slack never confirmed it; it is not sent again. `not_attached`: the session
 * is attached to no thread, or its requester is gone. `fenced`: the attempt no longer runs the session.
 * `external`: another organization shares the thread's channel.
 * `unconfirmed`: Slack never said, or said too long ago, that none does.
 * `unreviewed`: an earlier release listed the tool to the attempt's engine as
 * one nobody approves, so nobody was asked about this call. `masked`: part of
 * the text is hidden wherever a person is shown it (`maskForReader`), so nobody
 * could read all that would be posted.
 * `unseen`: the text holds characters a person does not see, or that change
 * the order they read it in (`holdsUnseen`).
 * `unapproved`: no approval of the requester's for this text is left to use.
 * `not_in_channel`: a private channel's people read the session it goes to,
 * and the requester is not one of them now. `channel_unconfirmed`: that could
 * not be told.
 */
export type ThreadPostOutcome =
  | "posted"
  | "duplicate"
  | "undelivered"
  | "unsure"
  | "masked"
  | "unseen"
  | "unapproved"
  | "not_attached"
  | "fenced"
  | "external"
  | "unconfirmed"
  | "not_in_channel"
  | "channel_unconfirmed"
  | "unreviewed";

/**
 * The posts of personal sessions attached to a Slack thread
 * (ThreadPersonalSession) to that thread, and of those that do work asked for
 * in a session others read to that session, and its thread where it answers in
 * one. Where a post goes is read from what is kept of the session, never given:
 * nothing a model writes picks a place.
 */
export type ThreadPostStore = {
  /** Null when the session is attached to nothing. */
  target(sessionId: string): Promise<ThreadPostTarget | null>;
  /**
   * Posts `text` to the session's thread, once per session and text, with
   * its receipt in the same transaction, and only on an approval the
   * requester gave for this very text, which it uses up. The channel's place
   * is read again inside it: only an `internal` one takes the post, and a
   * refusal for the place leaves a receipt of its own. An attempt an earlier
   * release listed the tool to unmarked posts nothing (`unreviewed`). That
   * refusal leaves its receipt and one line to the requester alone, which
   * holds nothing of the text, and asks that the attempt's engine be started
   * again before the session's next turn. A text part of which is hidden from
   * people, or not seen by them, is never posted, and its receipt does not
   * say which part.
   */
  post(input: ThreadPostCall & { text: string }): Promise<ThreadPostOutcome>;
};
