import type {
  McpAskChoice,
  SlackMessageRef,
  UserLocale,
} from "@werft-ai/contracts";
import type { StoredSourceSet } from "../../conversations/index.ts";
import type { SurfaceConversationScope } from "../../ports/surface-outbox-store.ts";

/** Where a need or question is, and whose it is. */
export type AccountAskPlace = {
  id: string;
  workspaceId: string;
  agentId: string;
  serverName: string;
  requesterUserId: string;
  requesterSlackUserId: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
};

/**
 * A turn that ended saying it needs its requester's own account of a server,
 * whose answer is in the thread or not coming.
 */
export type AccountAskDue = AccountAskPlace & {
  serverId: string;
  sessionId: string;
  sessionLinkId: string;
  /** The turn's public id, and the posts it was asked with. */
  turn: number;
  sources: StoredSourceSet | null;
  conversationScope: SurfaceConversationScope | null;
  /** Its one reader's own language. */
  locale: UserLocale | null;
  /** Since the turn said it. */
  waitedMs: number;
  /**
   * They were asked to connect the account and since have: only whether to
   * use it is left to ask.
   */
  connectedSince: boolean;
  /** What the work was asked with; null once a post it came from is deleted. */
  asked: string | null;
  /** Someone wrote to the agent in the thread since. */
  movedOn: boolean;
};

/** What decides which card is shown, or none, read as it is decided. */
export type AccountAskStanding = {
  place: "internal" | "external" | "unconfirmed" | "stale";
  /**
   * Whether anyone is to be asked: the turn was not stopped, the thread is
   * still its session's and no owner hid it, and the server is on for the
   * agent and takes a person's own account.
   */
  askable: boolean;
  /** Whether the person has an account of the server that works. */
  connected: boolean;
  /** What they last chose of the server in this thread. */
  chosen: McpAskChoice | null;
};

/** A question answered, for doing what was chosen. */
export type AccountAskChosen = AccountAskPlace & {
  choice: McpAskChoice;
  appId: string;
  /** What a new session of the agent's runs; null when it has none. */
  releaseId: string | null;
  /** The post the work was asked with: another's, where the person had it continued. */
  message: SlackMessageRef;
  /** Since it was chosen. */
  waitedMs: number;
  /** An owner hid the thread, where nothing starts or goes on. */
  hidden: boolean;
  /** Their session attached to this thread, once there is one. */
  attached: { sessionId: string } | null;
};

/**
 * A turn of a session attached to a thread that ended with nothing posted
 * there, or a post of one that did not get there, for the line that tells its
 * person so.
 */
export type AttachedTurnUnposted = Pick<
  AccountAskPlace,
  | "workspaceId"
  | "agentId"
  | "requesterSlackUserId"
  | "slackAppId"
  | "installationId"
  | "channelId"
  | "threadTs"
> & {
  sessionId: string;
  /** Null for a post made in no turn known. */
  turn: number | null;
  /**
   * The post, when it is one that did not get there: `failed` for good,
   * `unreviewed` when an earlier release let it go with nobody reading it
   * first, or `unconfirmed` when Slack never said whether it took it. For a
   * private channel's: `not_in_channel` when they are not in it, `not_checked`
   * when Slack never said whether they are, and `checking` while it is asked.
   */
  post?: {
    id: string;
    end:
      | "failed"
      | "unreviewed"
      | "unconfirmed"
      | "not_in_channel"
      | "not_checked"
      | "checking";
  };
  /** Its one reader's own language. */
  locale: UserLocale | null;
};

export type AccountAskPassStore = {
  /** The turns whose person is still to be told nothing was posted. */
  unposted(limit: number): Promise<AttachedTurnUnposted[]>;
  due(limit: number): Promise<AccountAskDue[]>;
  standing(due: AccountAskDue): Promise<AccountAskStanding>;
  /**
   * The need, or a question that waited for an account, becomes the question
   * its card asks; false when it is neither now.
   */
  opened(id: string, offered: readonly McpAskChoice[]): Promise<boolean>;
  /** As if chosen again what the person chose here before, with no card. */
  asBefore(
    id: string,
    choice: Exclude<McpAskChoice, "decline">,
  ): Promise<boolean>;
  drop(id: string): Promise<void>;
  /** Questions answered whose choice is still to do, the oldest first. */
  undone(limit: number): Promise<string[]>;
  /** Null when the question is not answered, or its choice is done. */
  chosen(id: string): Promise<AccountAskChosen | null>;
  /** What was chosen is done. */
  done(id: string): Promise<void>;
};
