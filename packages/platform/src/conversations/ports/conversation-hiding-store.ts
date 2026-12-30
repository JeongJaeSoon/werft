import type {
  ConversationDeleteReason,
  ConversationDeletion,
  ConversationHideReason,
  ConversationHideRequestState,
  HiddenConversationReason,
  HiddenConversationState,
  HiddenSessionRelation,
  SessionState,
  SessionStatus,
} from "@werft-ai/contracts";
import type { Caller, Principal } from "../../access-control/index.ts";
import type {
  ReauthProof,
  ReauthRefusal,
} from "../../access-control/ports/reauth-proof.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";

/** How a conversation to hide is named: whole, but for a session's prefix. */
export type HidingRef =
  /** A session's id, or a topic's. */
  | { by: "id"; id: string }
  | { by: "slack"; channelId: string; ts: string; threadTs: string | null }
  /** The first eight digits of a session id, as a screen shows it. */
  | { by: "session_prefix"; prefix: string };

/** Who asks about hidden conversations. */
export type HidingReader = {
  workspaceId: string;
  userId: string;
  viewer: SessionViewer;
  /** The primary owner: every conversation, seen or not. */
  all: boolean;
};

/** Where a conversation was held. A channel by its id alone. */
export type HidingPlaceView = {
  kind: "channel" | "private_channel" | "dm" | "routine" | "web";
  channelId: string | null;
  threadTs: string | null;
};

export type HidingSession = {
  id: string;
  relation: HiddenSessionRelation;
  /** Of an id in hand alone: null unless the reader may see the session. */
  title: string | null;
  status: SessionStatus;
  state: SessionState;
  agentId: string | null;
  requestedByUserId: string | null;
  /** The approvals and questions it waits on. */
  waiting: number;
};

/**
 * What a reader who may know of the conversation is shown of it. Nothing
 * here says that a part of it was left out: another agent's session they may
 * not see, or a copy.
 */
export type HidingConversation = {
  /** The session or, with none, the topic that names it. */
  nameId: string;
  sessionId: string | null;
  topicId: string | null;
  place: HidingPlaceView;
  title: string | null;
  agentId: string | null;
  requestedByUserId: string | null;
  lastAt: Date;
  sessions: HidingSession[];
  /** Lines of the channel's summary came from it. */
  summarized: boolean;
  pullRequests: string[];
  /** The routines made in it, which run on. */
  routines: { id: string; agentId: string; name: string }[];
  /** Work of its sessions ended with nobody knowing how. */
  unsettled: boolean;
};

export type HidingPreview =
  | { outcome: "not_found" }
  | { outcome: "hidden"; hiddenId: string }
  /** Null: there, and not the reader's to know anything more of. */
  | { outcome: "found"; conversation: HidingConversation | null };

export type HiddenConversationRow = {
  id: string;
  state: HiddenConversationState;
  reason: HiddenConversationReason;
  hiddenAt: Date;
  /** Null when hidden again after a restore. */
  hiddenByUserId: string | null;
  deleteReason: ConversationDeleteReason | null;
  deleteByUserId: string | null;
  deleteAfter: Date | null;
  /** Null where no deletion is booked. */
  deleteMemory: boolean | null;
  deletedAt: Date | null;
  deletionReleasedAt: Date | null;
  /** Its deletion is booked, and the reader may call it off. */
  callableOff: boolean;
  nameId: string;
  /** Null for one the reader hid without seeing it. */
  conversation: HidingConversation | null;
};

export type HideRequestRow = {
  id: string;
  requestedByUserId: string;
  requestedAt: Date;
  reason: ConversationHideReason | null;
};

/** What one of a conversation's people is told of its hiding. */
export type HidingTold = {
  /** They started it, and it is not hidden. */
  mayAsk: boolean;
  /** Their request that waits. */
  request: { id: string; requestedAt: Date } | null;
  /** They ask by a message of a code channel its work was moved to. */
  inCodeChannel: boolean;
  /** Null as well for one they could not have seen. */
  hidden: {
    hiddenAt: Date;
    /** When they asked for it, if they did. */
    requestedAt: Date | null;
    /** Whom they ask to bring it back. */
    restoredBy: "owner" | "primary_owner";
    /** Its content is being deleted, or is. */
    deletion: ConversationDeletion | null;
    inSlack: boolean;
  } | null;
};

/** Someone's act on a hidden conversation, with the receipt it leaves. */
export type HidingAct = HidingReader & {
  principal: Principal;
  receiptId: string;
};

export type HideResult =
  | { outcome: "hidden"; hiddenId: string; hiddenAt: Date }
  | { outcome: "not_found" }
  | { outcome: "already_hidden" };

/** `not_found` also for one the reader may not know of. */
export type HiddenChange =
  | { outcome: "done" }
  | { outcome: "not_found" }
  | { outcome: "wrong_state"; state: HiddenConversationState }
  /** Hidden by an owner who could not see it: the primary owner's to do. */
  | { outcome: "primary_owner_only" }
  /** No owner any more, whatever they were when the caller checked. */
  | { outcome: "owner_only" }
  /** Booked by another owner: theirs to call off, or the primary owner's. */
  | { outcome: "scheduled_by_another" };

export interface ConversationHidingStore {
  isPrimaryOwner(
    person: Pick<HidingReader, "workspaceId" | "userId">,
  ): Promise<boolean>;
  preview(input: HidingReader & { ref: HidingRef }): Promise<HidingPreview>;
  /**
   * Hides the conversation with every session opened from it and every copy
   * of one, but for the copies in `keep` that the reader may see, and stops
   * what runs in them. By `requestId`: the one it asks for, for its reason.
   */
  hide(
    input: HidingAct &
      (
        | { ref: HidingRef; reason: ConversationHideReason; keep: string[] }
        | { requestId: string }
      ),
  ): Promise<HideResult>;
  restore(input: HidingAct & { hiddenId: string }): Promise<HiddenChange>;
  /**
   * Books the deletion of a hidden conversation of the owner's list, days from
   * now, with every session hidden with it. They just proved who they are, by
   * a proof its receipt uses up. `sessions_changed` when they are shown not
   * `sessionCount` sessions; nothing says that there are others.
   */
  scheduleDeletion(
    input: Pick<HidingAct, "workspaceId" | "userId" | "viewer"> & {
      principal: Caller;
      hiddenId: string;
      reason: ConversationDeleteReason;
      /** Whether what its sessions wrote in memory is deleted with it. */
      memory: boolean;
      sessionCount: number;
      proof: ReauthProof;
    },
  ): Promise<
    HiddenChange | { outcome: "sessions_changed" } | { outcome: ReauthRefusal }
  >;
  /**
   * Calls off a booked deletion whose days are not over; the conversation
   * stays hidden. For the owner who booked it and the primary owner, and for
   * every owner who has it in their list once who booked it is one no more.
   */
  cancelDeletion(
    input: Omit<HidingAct, "all"> & { hiddenId: string },
  ): Promise<HiddenChange>;
  list(
    input: HidingReader & { cursor: string | undefined; limit: number },
  ): Promise<{ items: HiddenConversationRow[]; nextCursor: string | null }>;
  find(
    input: HidingReader & { hiddenId: string },
  ): Promise<HiddenConversationRow | null>;
  /** Whether a booking would be told to the primary owner in Slack now. */
  tellsPrimaryOwner(workspaceId: string): Promise<boolean>;

  /** The requests that wait, oldest first. */
  requests(workspaceId: string): Promise<HideRequestRow[]>;
  /** False when it no longer waits. */
  refuse(input: HidingAct & { requestId: string }): Promise<boolean>;
  toldOf(
    input: Omit<HidingReader, "all"> & { ref: HidingRef },
  ): Promise<HidingTold>;
  /** Null when the caller did not start the conversation, or it is hidden. */
  ask(input: {
    workspaceId: string;
    userId: string;
    ref: HidingRef;
    reason: ConversationHideReason | null;
    requestId: string;
  }): Promise<{ id: string; requestedAt: Date } | null>;
  /** False when it no longer waits, or is not the caller's. */
  withdraw(input: {
    workspaceId: string;
    userId: string;
    requestId: string;
  }): Promise<boolean>;
  /**
   * Takes back the caller's request that waits for the conversation:
   * `withdrawn`, or what became of their last one before. Null for none.
   */
  withdrawAt(input: {
    workspaceId: string;
    userId: string;
    ref: HidingRef;
  }): Promise<
    "withdrawn" | Exclude<ConversationHideRequestState, "waiting"> | null
  >;
}

/** What someone who started a conversation asks of its hiding. */
export type ConversationHideAsks = Pick<
  ConversationHidingStore,
  "toldOf" | "ask" | "withdraw" | "withdrawAt"
>;
