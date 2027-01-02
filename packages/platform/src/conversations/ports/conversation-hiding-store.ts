import type {
  ConversationDeleteReason,
  ConversationDeletion,
  HiddenConversationState,
  HiddenSessionRelation,
  SessionState,
  SessionStatus,
} from "@werft-ai/contracts";
import type { Caller } from "../../access-control/index.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { ConversationRefusal } from "../conversation-authority.ts";

/** How a conversation to hide is named: whole, but for a session's prefix. */
export type HidingRef =
  /** A session's id, or a topic's. */
  | { by: "id"; id: string }
  | { by: "slack"; channelId: string; ts: string; threadTs: string | null }
  /** The first eight digits of a session id, as a screen shows it. */
  | { by: "session_prefix"; prefix: string };

/** Who asks about a conversation: a signed-in person. */
export type HidingReader = {
  workspaceId: string;
  userId: string;
  viewer: SessionViewer;
};

/** Where a conversation was held. A channel by its id alone. */
export type HidingPlaceView = {
  kind: "channel" | "private_channel" | "dm" | "routine" | "web";
  channelId: string | null;
  threadTs: string | null;
  /** Something written in it stands in Slack: a 1:1's may, in no thread. */
  inSlack: boolean;
};

export type HidingSession = {
  id: string;
  relation: HiddenSessionRelation;
  title: string | null;
  status: SessionStatus;
  state: SessionState;
  agentId: string | null;
  requestedByUserId: string | null;
  /** The approvals and questions it waits on. */
  waiting: number;
};

/**
 * What a reader who sees the conversation is shown of it. Nothing here says
 * that a part of it was left out: another agent's session they may not see,
 * or a copy.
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
  /** Threads beside what was written in the talk itself, which stay. */
  threadsStay: boolean;
};

/** What the reader may do to a conversation; each null when they may. */
export type HidingRights = {
  hide: ConversationRefusal | null;
  delete: ConversationRefusal | null;
  /** Each takes a reason they write. */
  writtenReason: boolean;
};

export type HidingPreview =
  | { outcome: "not_found" }
  | { outcome: "hidden"; hiddenId: string }
  | {
      outcome: "found";
      rights: HidingRights;
      /** It is hidden already, with another conversation it went on from. */
      hiddenWithAnother: boolean;
      /** Null: there, and not the reader's to know anything more of. */
      conversation: HidingConversation | null;
    };

export type HiddenConversationRow = {
  id: string;
  state: HiddenConversationState;
  hiddenAt: Date;
  /**
   * Null when no one's act alone hid it, as again after a restore, and for a
   * reader who does not see it.
   */
  hiddenByUserId: string | null;
  deleteReason: ConversationDeleteReason | null;
  deleteByUserId: string | null;
  deleteAfter: Date | null;
  deletedAt: Date | null;
  deletionReleasedAt: Date | null;
  rights: HidingRights;
  /** Its deletion is booked, and the reader may call it off. */
  callableOff: boolean;
  /** Calling the booked deletion off shows it again as before the booking. */
  returnsWhenCalledOff: boolean;
  nameId: string;
  /** One session alone, whose deletion Werft booked as nobody used it. */
  unused: boolean;
  /** Null for one the reader does not see. */
  conversation: HidingConversation | null;
};

/** What a person who opens a conversation is told of its hiding. */
export type HidingTold = {
  /** What they may do from its menu; nothing once it is hidden. */
  mayHide: boolean;
  mayDelete: boolean;
  /** Null as well for one they could not have seen. */
  hidden: {
    /** Null where it is not in their list of hidden ones. */
    id: string | null;
    hiddenAt: Date;
    /** Who brings it back; `person`: whose it is. */
    restoredBy: "you" | "person" | "owner" | "primary_owner";
    /** When its content is deleted, while that can be called off. */
    deleteAfter: Date | null;
    /** Calling that off shows it again as before the booking. */
    returnsWhenCalledOff: boolean;
    /** As in the list: one session alone, which nobody used. */
    unused: boolean;
    /** Its content is being deleted, or is. */
    deletion: ConversationDeletion | null;
    inSlack: boolean;
  } | null;
};

/** Someone's act on a conversation, with the receipt it leaves. */
export type HidingAct = HidingReader & {
  principal: Caller;
  receiptId: string;
  /** They wrote a reason, which their permission is recorded with. */
  reasonWritten: boolean;
};

/**
 * Why nothing was done; the state is the conversation's now, `shown` for one
 * that someone else brought back first.
 */
export type HidingRefused =
  | { outcome: "refused"; refusal: ConversationRefusal }
  | { outcome: "reason_required"; written: boolean }
  | { outcome: "wrong_state"; state: HiddenConversationState | "shown" };

export type HideResult = { outcome: "hidden"; hiddenId: string };
/** It is out of sight already, until its booked deletion, and stays as it is. */
type HideBooked = {
  outcome: "booked";
  hiddenId: string;
  deleteAfter: Date;
};
export type HideOutcome = HideResult | HideBooked | HidingRefused;
export type HiddenChange = { outcome: "done" } | HidingRefused;

/**
 * An act on what is as the act would have it is done and changes nothing when
 * it was the same person who made it so, and `wrong_state` when it was
 * another: the days of a booked deletion are never counted again by it.
 */
export interface ConversationHidingStore {
  preview(input: HidingReader & { ref: HidingRef }): Promise<HidingPreview>;
  /**
   * Hides the conversation with every session opened from it and the copies
   * that go with it (`copyGoesWith`), and stops what runs in them.
   */
  hide(input: HidingAct & { ref: HidingRef }): Promise<HideOutcome>;
  /**
   * Brings the conversation back. A copy hidden with it that others bring
   * back stays hidden, as a conversation of its own.
   */
  restore(input: HidingAct & { hiddenId: string }): Promise<HiddenChange>;
  /**
   * Books the deletion of the conversation, days from now, with every session
   * opened from it and every copy as they are now; one not hidden yet goes out
   * of sight here. `reason` is null for a written one.
   */
  scheduleDeletion(
    input: HidingAct & {
      ref: HidingRef;
      reason: ConversationDeleteReason | null;
    },
  ): Promise<HideResult | HidingRefused>;
  /**
   * Calls off a booked deletion whose days are not over: everything it was to
   * take is as it was before, in sight or hidden. That of an unused session is
   * called off by an owner who sees it, or by the person of a 1:1.
   */
  cancelDeletion(
    input: Omit<HidingAct, "reasonWritten"> & { hiddenId: string },
  ): Promise<HiddenChange>;
  list(
    input: HidingReader & { cursor: string | undefined; limit: number },
  ): Promise<{ items: HiddenConversationRow[]; nextCursor: string | null }>;
  /** One in the reader's list, or one they may do something to. */
  find(
    input: HidingReader & { hiddenId: string },
  ): Promise<HiddenConversationRow | null>;
  toldOf(input: HidingReader & { ref: HidingRef }): Promise<HidingTold>;
  /**
   * The conversation's sessions that the reader may see, its copies among
   * them. None for one they may not see, or may not know is hidden.
   */
  sessionsSeen(input: HidingReader & { ref: HidingRef }): Promise<string[]>;
}
