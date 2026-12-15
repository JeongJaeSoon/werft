import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  UserId,
} from "@werft-ai/contracts";
import type {
  FollowUpEndReason,
  FollowUpState,
} from "@werft-ai/contracts/follow-ups";
import type { Principal } from "../../access-control/index.ts";

/** The person who asked first along a chain of woken turns. */
export type FollowUpAskedBy = { kind: "user" | "slack_user"; id: string };

/** Times are epoch ms on the database's clock. */
export type FollowUpRecord = {
  id: string;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  armedTurnId: ConversationTurnId;
  askedBy: FollowUpAskedBy;
  sourceTs: string;
  dueAt: number;
  /** Kept only while pending. */
  note: string | null;
  state: FollowUpState;
  endReason: FollowUpEndReason | null;
  endedByUserId: UserId | null;
  wokenTurnId: ConversationTurnId | null;
  createdAt: number;
  endedAt: number | null;
};

export type FollowUpArmInput = {
  id: string;
  workspaceId: string;
  /** The turn that sets it: its thread is the follow-up's. */
  armedTurnId: ConversationTurnId;
  askedBy: FollowUpAskedBy;
  sourceTs: string;
  afterMinutes: number;
  note: string;
};

export type FollowUpArm =
  | {
      outcome: "armed";
      followUp: FollowUpRecord;
      /** The note of the one it replaced in its thread, if one was pending. */
      replacedNote: string | null;
    }
  | { outcome: "unknown_turn" }
  // No Date holds the asked time.
  | { outcome: "bad_time" };

export type FollowUpCancelInput = {
  workspaceId: string;
  target: { id: string } | { agentId: string; topicId: ConversationTopicId };
  /** A person cancelling from a press with no Werft user names none. */
  by: { kind: "person"; userId: UserId | null } | { kind: "agent" };
};

/** A follow-up as the console lists it, with where it is. */
export type FollowUpListed = FollowUpRecord & {
  /** A DM, or a channel no binding calls public: its note is not every admin's. */
  closed: boolean;
  thread: { teamId: string; channelId: string; ts: string } | null;
};

/** One conversation an agent's follow-ups are in. */
export type FollowUpConversation = {
  conversationId: ConversationId;
  closed: boolean;
  pending: number;
};

export type FollowUpPageInput = {
  workspaceId: string;
  agentId: string;
  state: "pending" | "ended" | null;
  /** Only these conversations' follow-ups; null for every one. */
  conversationIds: readonly ConversationId[] | null;
  cursor: string | undefined;
  limit: number;
};

export type FollowUpAudit = { principal: Principal; receiptId: string };

/**
 * The follow-ups an agent's turns set, one pending per thread. A row leaves
 * `pending` once and keeps no note after. Whether the caller may set or
 * cancel one is judged before these are called.
 */
export interface FollowUpStore {
  /**
   * Sets a follow-up in the thread of `armedTurnId`, read in `workspaceId`,
   * due `afterMinutes` from the database's now (raised to the earliest).
   * One pending there already is `replaced`, never refused: two sets at
   * once each succeed, one after the other.
   */
  armAtomic(input: FollowUpArmInput): Promise<FollowUpArm>;
  /**
   * Ends the pending follow-up the target names as `cancelled`, once; null
   * when none is pending there, as when it ended already.
   */
  cancelAtomic(input: FollowUpCancelInput): Promise<FollowUpRecord | null>;
  /**
   * `cancelAtomic` by id for a person in the console, with its receipt in
   * the same transaction. When it had ended already: the row as it is and
   * no receipt. Null when the workspace has no such follow-up.
   */
  cancelAudited(
    input: { workspaceId: string; id: string; userId: UserId | null },
    audit: FollowUpAudit,
  ): Promise<{ followUp: FollowUpListed; receiptId: string | null } | null>;
  /** One follow-up of the workspace; null for any other. */
  find(workspaceId: string, id: string): Promise<FollowUpListed | null>;
  /** The conversations the agent's follow-ups are in, with pending counts. */
  conversations(
    workspaceId: string,
    agentId: string,
  ): Promise<FollowUpConversation[]>;
  /**
   * Newest first by when set, then id. A cursor the store did not mint
   * throws InvalidCursorError.
   */
  page(
    input: FollowUpPageInput,
  ): Promise<{ items: FollowUpListed[]; nextCursor: string | null }>;
}
