import type {
  GitHubPolicyReceiptFields,
  ReceiptActor,
  SessionPush,
} from "@werft-ai/contracts";
import type { PushOutcome, PushPolicyApproval } from "./push-outcome.ts";

/** One ref a push names. */
export type PushCommand = {
  ref: string;
  /** What the client saw it hold, null for nothing. */
  previous: string | null;
  /** What it is to hold: a commit, or a tag of one. Null deletes it. */
  commit: string | null;
};

/** Whose push it is and what let it through, for every record of it. */
export type SessionPushBy = {
  ownerId: string;
  sessionId: string;
  turnId: string;
  actor: ReceiptActor;
  requestId: string;
  repositoryId: string;
  policyApproval: PushPolicyApproval | null;
  policyFields: GitHubPolicyReceiptFields | null;
};

/** One ref of a session's `git push`, as its `push` receipt records it. */
export type SessionPushRecord = SessionPushBy & {
  /** The row `begin` wrote; null when nothing was sent. */
  id: string | null;
  /** Null when the push ended before it named a ref. */
  command: PushCommand | null;
  outcome: PushOutcome;
  /** It was sent and nobody learned what became of it. */
  unknown: boolean;
  /** What the client was told of a push that failed; null is pushed. */
  reason: string | null;
};

/**
 * What a session's pushes left. A row written ahead of the send is what says
 * later that the session pushed the branch and who had asked for it.
 */
export interface SessionPushRecords {
  /**
   * Writes the push's row, `sent`, and gives back its id. A push it throws
   * for is not sent.
   */
  begin(push: SessionPushBy & { command: PushCommand }): Promise<string>;
  /**
   * Its sender is still at it. Said every half minute, for GitHub not to be
   * asked, nor a person, what became of a push that is on its way.
   */
  sending(id: string): Promise<void>;
  /**
   * Writes how the push ended: its receipt and, of one that was sent, its row.
   * An unknown end leaves the row as `begin` wrote it, and the receipt to
   * whoever learns the end. A push has one end and one receipt: an answer that
   * comes after another end was written is noted beside it when it differs.
   */
  end(push: SessionPushRecord): Promise<void>;
  /** The newest pushes of the owner's session, newest first. */
  list(ownerId: string, sessionId: string): Promise<SessionPush[]>;
}
