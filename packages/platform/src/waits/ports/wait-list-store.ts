import type {
  AgentId,
  SessionId,
  UserId,
  WaitEndReason,
  WaitHeldCause,
  WaitHeldReason,
  WaitId,
  WaitState,
  WaitStopReason,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { PageRow } from "../../conversations/ports/follow-up-store.ts";
import type { InboundEvent } from "../../inbound/ports/inbound-event-store.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { PullRequestWaitKind } from "../wait-github-read.ts";

/** A session's wait as a list shows it, with what came in for it. */
export type WaitListed = {
  id: WaitId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  sessionId: SessionId;
  state: WaitState;
  heldReason: WaitHeldReason | null;
  /** Of a `same_failure` hold whose turns were refused the model. */
  heldCause: WaitHeldCause | null;
  /** What it waited for came, and the provider refuses the call that carries on. */
  connectionRefused: boolean;
  endReason: WaitEndReason | null;
  target: {
    kind: PullRequestWaitKind;
    /** `owner/name`, or the catalog's id once the repository left it. */
    repository: string;
    /** Null for a commit with no pull request, or a push that opens it later. */
    pullRequestNumber: number | null;
    /** The commit whose checks it waits for; null for one of a number alone. */
    commitSha: string | null;
    /** The branch of the push an earlier version's wait hangs on; null for none. */
    branch: string | null;
    url: string | null;
  };
  askedBy: { kind: "user" | "slack_user"; id: string };
  createdAt: Date;
  expiresAt: Date;
  heldAt: Date | null;
  endedAt: Date | null;
  /** The Slack thread the session answers in; null for one with none. */
  thread: { teamId: string; channelId: string; ts: string } | null;
  note: string | null;
  /** The last ones, oldest first. */
  events: InboundEvent[];
};

export type WaitListScope = {
  workspaceId: WorkspaceId;
  /** Null for every agent's. */
  agentId: string | null;
  /** Only those this person asked for; null for anyone's. */
  askedBy: UserId | null;
  /** Null for any session's. */
  sessionId: SessionId | null;
  /** Only those armed in a session this viewer sees, neither listed nor counted otherwise. */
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
  /** `owner/name`, or the catalog's id once the repository left it. */
  repository: string;
  /** Null where it has none, or was never opened. */
  pullRequestNumber: number | null;
  commitSha: string | null;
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

/** Every call stays in the workspace it names, and tells of sessions' waits. */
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
   * transaction; a turn it woke already runs on. When it had ended already:
   * the row as it is and no receipt. Null when the workspace has none.
   */
  cancelAudited(
    input: { workspaceId: WorkspaceId; id: WaitId },
    audit: { principal: Principal; receiptId: string },
  ): Promise<{ wait: WaitListed; receiptId: string | null } | null>;
}
