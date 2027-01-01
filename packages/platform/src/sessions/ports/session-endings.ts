import type {
  EndingAskedAs,
  EndingCause,
  LateWorkResult,
  SessionId,
  UnconfirmedWorkKind,
} from "@werft-ai/contracts";
import type { SessionViewer } from "./session-share-store.ts";

/**
 * What became of work a session was doing outside as it ended. `open`: the
 * platform is still at it; `unread`: GitHub is still to be asked. `unknown`
 * is what is left when neither can say.
 */
export type EndingWorkOutcome =
  | "open"
  | "unread"
  | "done"
  | "not_done"
  | "unknown";

/** Names only: never what a call sent. */
export type EndingWork =
  | { kind: "push"; pushId: string; outcome: EndingWorkOutcome }
  | {
      kind: "tool";
      server: string;
      tool: string;
      outcome: EndingWorkOutcome;
      /** When it was called, for the one call GitHub can say the end of. */
      calledAt?: string;
      /** The requests whose receipts can still say how a GitHub call ended. */
      requestIds?: string[];
    }
  | { kind: "other"; outcome: "unknown" };

/** What GitHub is asked of one session's work. */
export type EndingLook =
  | {
      of: "push";
      pushId: string;
      repositoryId: string;
      branch: string;
      /** Null when the push deleted the branch. */
      commit: string | null;
    }
  | {
      /** Whether the call that opens a pull request opened one. */
      of: "pull_request";
      calledAt: Date;
      /** Every branch the session pushed: one of them is its head. */
      branches: readonly { repositoryId: string; branch: string }[];
    };

export type EndingAnswer = (
  | { of: "push"; pushId: string }
  | { of: "pull_request" }
) & { outcome: "done" | "not_done" | "unknown" };

/** An ended session's notice as the inbox of the person it is for lists it. */
export type UnseenEndingNotice = {
  id: string;
  /** Null for an owner who cannot see the session now. */
  sessionId: SessionId | null;
  as: EndingAskedAs;
  cause: EndingCause;
  /** Null for an agent they are not told of by name. */
  agentName: string | null;
  /** Null when they cannot see the session now. */
  session: { title: string | null } | null;
  endedAt: Date;
  /** For an owner who cannot see the session; else empty. */
  workKinds: UnconfirmedWorkKind[];
  /** Absent while nobody can say how all of the work came out. */
  result?: LateWorkResult | undefined;
  /** Whether a push to GitHub can keep what the session cannot save. */
  pushable: boolean;
  toldAt: Date;
};

/**
 * What a person is told of in the console: the endings no direct message
 * could tell them.
 */
export interface EndingNoticeStore {
  list(input: {
    workspaceId: string;
    userId: string;
    viewer: SessionViewer;
    limit: number;
  }): Promise<UnseenEndingNotice[]>;
  /** False for a notice that is not this person's. */
  markSeen(input: { userId: string; id: string }): Promise<boolean>;
}

export interface SessionEndingReadStore {
  /** The ended sessions with something to ask, each leased to this caller. */
  claimUnread(input: {
    limit: number;
    leaseMs: number;
  }): Promise<{ endingId: string; sessionId: string; looks: EndingLook[] }[]>;
  /**
   * Writes the answers, and has what is still unread asked again after
   * `againInMs` while the ending waits on it. An answer that comes after the
   * ending was told is kept too, and tells no one again.
   */
  record(
    endingId: string,
    answers: readonly EndingAnswer[],
    againInMs: number,
  ): Promise<void>;
}
