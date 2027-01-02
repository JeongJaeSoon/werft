import type {
  AgentId,
  ConversationId,
  SessionId,
  UserId,
  WaitEndReason,
  WaitHeldCause,
  WaitHeldReason,
  WaitId,
  WaitNoticeSubject,
  WaitState,
  WaitStopReason,
  WaitTargetKind,
  WorkspaceId,
} from "@werft-ai/contracts";
import type {
  AskerBehindChannels,
  Principal,
} from "../../access-control/index.ts";
import type { PageRow } from "../../conversations/ports/follow-up-store.ts";
import type { InboundEvent } from "../../inbound/ports/inbound-event-store.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** A wait as a list shows it, with what came in for it. */
export type WaitListed = {
  id: WaitId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  /** Where it was armed, and goes on. */
  place: { sessionId: SessionId } | { conversationId: ConversationId };
  state: WaitState;
  /** Armed by the server on a pull request that is the session's work. */
  followsReviews: boolean;
  heldReason: WaitHeldReason | null;
  /** Of a `same_failure` hold whose turns were refused the model. */
  heldCause: WaitHeldCause | null;
  /** What it waited for came, and the provider refuses the call that carries on. */
  connectionRefused: boolean;
  endReason: WaitEndReason | null;
  target: {
    kind: WaitTargetKind;
    /** The time one for a time was set for; null for any other. */
    dueAt: Date | null;
    /**
     * `owner/name`, or the catalog's id once the repository left it; null
     * for a reply and a time.
     */
    repository: string | null;
    /**
     * Null for a commit with no pull request, a push that opens it later, and
     * a reply.
     */
    pullRequestNumber: number | null;
    /** The commit whose checks it waits for; null for one of a number alone. */
    commitSha: string | null;
    url: string | null;
  };
  askedBy: { kind: "user" | "slack_user"; id: string };
  createdAt: Date;
  expiresAt: Date;
  heldAt: Date | null;
  endedAt: Date | null;
  /**
   * The replies on its pull request are off, and a person may turn them on
   * again: the request is open and still the session's work, which waits for
   * no review of it that someone asked for.
   */
  canTurnOn: boolean;
  /** The Slack thread it answers in; null for a session with none. */
  thread: { teamId: string; channelId: string; ts: string } | null;
  note: string | null;
  /** The last ones, oldest first. */
  events: InboundEvent[];
};

/** The wait an armed line tells of, as its redraw reads it. */
export type SurfaceCardWait = WaitNoticeSubject & {
  /** Null while it is open. */
  endReason: WaitEndReason | null;
  /** As {@link WaitListed.canTurnOn}. */
  canTurnOn: boolean;
  /** The replies are off, whether or not they may be turned on now. */
  repliesOff: boolean;
  /** An emergency stop holds it. */
  stopped: boolean;
  /** Its work is stopped, and it goes with a person's next words. */
  heldForWords: boolean;
};

export type WaitListScope = {
  workspaceId: WorkspaceId;
  /** Null for every agent's. */
  agentId: string | null;
  /** Only those this person asked for; null for anyone's. */
  askedBy: UserId | null;
  /** The session's and those of the thread it is the work of; null for any. */
  sessionId: SessionId | null;
  /** Only those armed where this viewer sees, neither listed nor counted otherwise. */
  viewer: SessionViewer;
};

/** A wait that goes no further, as the person who asked is told of it. */
export type StoppedWait = {
  id: WaitId;
  sessionId: SessionId;
  sessionTitle: string | null;
  /** Null, as its name, for an agent a session list would not name to them. */
  agentId: AgentId | null;
  agentName: string | null;
  reason: WaitStopReason;
  /** Of a `same_failure` hold whose turns were refused the model. */
  heldCause: WaitHeldCause | null;
  /**
   * `owner/name`, or the catalog's id once the repository left it; null for
   * a time.
   */
  repository: string | null;
  /** Null where it has none, or was never opened. */
  pullRequestNumber: number | null;
  commitSha: string | null;
  /** The time one for a time was set for; null for any other. */
  dueAt: Date | null;
  stoppedAt: Date;
};

/** The stops no Slack thread told of, for the inbox of the person who asked. */
export interface StoppedWaitStore {
  /**
   * The viewer's own, longest stopped first, `limit` at most: in a session
   * they still see that has no Slack thread. One they opened since it
   * stopped, or an ended one its session armed again, is not listed.
   */
  list(input: {
    workspaceId: WorkspaceId;
    askedBy: UserId;
    viewer: SessionViewer;
    limit: number;
  }): Promise<StoppedWait[]>;
  /** Notes that they opened it; false when the workspace has none of theirs. */
  markSeen(input: {
    workspaceId: WorkspaceId;
    askedBy: UserId;
    id: WaitId;
  }): Promise<boolean>;
}

/** Every call stays in the workspace it names. */
export interface WaitListStore {
  /**
   * Newest first by when armed, then id. A cursor the store did not mint
   * throws InvalidCursorError.
   */
  page(
    input: WaitListScope & {
      state: "open" | "ended";
      cursor: string | undefined;
      limit: number;
    },
  ): Promise<PageRow<WaitListed>[]>;
  counts(input: WaitListScope): Promise<{ open: number; ended: number }>;
  /** The agent the session works as; null when the workspace has none. */
  agentOfSession(
    workspaceId: WorkspaceId,
    sessionId: SessionId,
  ): Promise<AgentId | null>;
  find(workspaceId: WorkspaceId, id: WaitId): Promise<WaitListed | null>;
  /**
   * Ends the wait for a person in the console, with its receipt in the same
   * transaction, and the turn it woke that has not started; one at work goes
   * on to its end (`turnGoesOn`). When it had ended already: the row as it is
   * and no receipt. Null when the workspace has none.
   */
  cancelAudited(
    input: { workspaceId: WorkspaceId; id: WaitId },
    audit: { principal: Principal; receiptId: string },
  ): Promise<{
    wait: WaitListed;
    receiptId: string | null;
    turnGoesOn: boolean;
  } | null>;
  /**
   * Who a session's wait is for and the private channels the session sits
   * behind; null for one of no person, and where there is none.
   */
  askerOf(input: {
    workspaceId: WorkspaceId;
    id: WaitId;
  }): Promise<AskerBehindChannels | null>;
  /**
   * Turns the replies of a `canTurnOn` wait on again, as a new wait for what
   * happens from now on, with its receipt in the same transaction. Of any
   * other, and of one whose asker could not have the agent go on now: the row
   * as it is and no receipt. Null when the workspace has none.
   */
  turnOnAudited(
    input: { workspaceId: WorkspaceId; id: WaitId },
    audit: { principal: Principal; receiptId: string },
  ): Promise<{ wait: WaitListed; receiptId: string | null } | null>;
}
