import type { WebSessionId } from "@werft-ai/contracts";
import type { OwnWorkNotStarted } from "../../extensions/ports/mcp-account-ask-store.ts";
import type { AccountAskStanding } from "./account-ask-pass-store.ts";
import type { OwnWorkStand } from "./own-work-stand.ts";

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
  /** Where it stands, and whether the turn answered a part of it. */
  stand: OwnWorkStand;
  rest: boolean;
  /**
   * What its person is told of the same. `asking`: the question is about to
   * come. `ask`, `connect`: it is open, to use or to connect the account.
   * `review`: the answer waits in their own session for them to read. The rest
   * of them say why the work did not start.
   */
  step:
    | OwnWorkStand
    | "asking"
    | "ask"
    | "connect"
    | "review"
    | "declined"
    | "connect_lapsed"
    | "start_refused"
    | "start_failed";
  /** Their own session, once there is one, and its last turn of this work. */
  ownSessionId: string | null;
  ownTurn: number | null;
  /** The answer that did not go up; null while it may, and with none. */
  answer: string | null;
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
  /** As `AccountAskPassStore.open`, `close` and `done`. */
  open(limit: number): Promise<WebAccountAskDue[]>;
  close(id: string): Promise<void>;
  done(id: string, notStarted?: OwnWorkNotStarted): Promise<void>;
  /**
   * The private channels whose people read the session; null when it is such
   * people's and no channel of theirs is known.
   */
  privateChannels(
    sessionId: string,
  ): Promise<{ agentId: string; channelId: string }[] | null>;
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
