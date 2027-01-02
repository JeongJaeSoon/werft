import type { WebSessionId } from "@werft-ai/contracts";
import type { AccountAskStanding } from "./account-ask-pass-store.ts";

/**
 * A turn asked on the web, in a session others read too, that ended saying it
 * needs its requester's own account of a server.
 */
export type WebAccountAskDue = {
  id: string;
  workspaceId: string;
  agentId: string;
  serverId: string;
  requesterUserId: string;
  /** The session it was asked in. */
  sessionId: string;
  turn: number;
  waitedMs: number;
  /** As `AccountAskDue.connectedSince`. */
  connectedSince: boolean;
  /** The channels the session answers in, to ask Slack of again. */
  channelIds: string[];
};

/** A question answered, for doing what was chosen. */
export type WebAccountAskChosen = {
  id: string;
  workspaceId: string;
  agentId: string;
  requesterUserId: string;
  /** What a new session of the agent's runs; null when it has none. */
  releaseId: string | null;
  /** The browser session the work was asked from. */
  webSessionId: WebSessionId | null;
  /**
   * What the work was asked with, and what the person themselves wrote in the
   * session before it, oldest first; null once a message it came from is
   * deleted.
   */
  words: { text: string; earlier: string[] } | null;
  /** They may write in the session still, and it takes work. */
  stands: boolean;
  waitedMs: number;
  /** Their own session for this one, once there is one. */
  attachedSessionId: string | null;
};

/** What one piece of work that waits on a person's account is at. */
export type SessionOwnWork = {
  askId: string;
  /** The turn the question came up in. */
  turn: number;
  requester: { userId: string; name: string | null };
  serverName: string;
  /**
   * `ask`, `connect`: open, to use or to connect the account. `working`: the
   * person's own session is at it, or about to be. `review`: its answer waits
   * there for them to read. `posted`: what they posted is read here.
   * `declined`: they chose not to use the account. `unposted`: their session
   * ended with nothing posted, or what waits there may go nowhere now.
   * `stopped`: it ended before that.
   */
  step:
    | "ask"
    | "connect"
    | "working"
    | "review"
    | "posted"
    | "declined"
    | "unposted"
    | "stopped";
  /** Their own session, once there is one. */
  ownSessionId: string | null;
  /**
   * Of `unposted`: a private channel's people read the session, and the person
   * was not in it, or that could not be told. Null for any other reason.
   */
  heldBackFor: "not_in_channel" | "channel_unconfirmed" | null;
  /** Of `review`: the post goes to the session's Slack thread too. Else null. */
  postsToSlack: boolean | null;
};

/** What a person posted to the session from their own. */
export type SessionPost = {
  id: string;
  turn: number;
  requester: { userId: string; name: string | null };
  text: string;
  servers: string[];
  at: Date;
};

export type WebOwnAccountStore = {
  due(limit: number): Promise<WebAccountAskDue[]>;
  standing(due: WebAccountAskDue): Promise<AccountAskStanding>;
  /** As `AccountAskPassStore.opened`. */
  opened(id: string, offered: readonly ("review" | "decline")[]): Promise<void>;
  /** As if chosen again what the person chose in the session before. */
  asBefore(id: string, choice: "allow" | "review" | "decline"): Promise<void>;
  drop(id: string): Promise<void>;
  undone(limit: number): Promise<string[]>;
  chosen(id: string): Promise<WebAccountAskChosen | null>;
  /** The question's work goes on in this session of its person's. */
  attach(id: string, ownSessionId: string): Promise<void>;
  done(id: string): Promise<void>;
  /**
   * Shows the posts that went to Slack too once Slack took them, and takes
   * away those it did not.
   */
  settlePosts(): Promise<void>;
  list(
    workspaceId: string,
    sessionId: string,
  ): Promise<{ work: SessionOwnWork[]; posts: SessionPost[] }>;
};
