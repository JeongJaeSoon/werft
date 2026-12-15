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
}
