import type { StoredSourceSet } from "../../conversations/index.ts";
import type {
  SurfaceConversationScope,
  SurfaceLinkedTurnTarget,
} from "../../ports/surface-outbox-store.ts";
import type { AskedRequest } from "../../sessions/ports/pending-requests.ts";

/**
 * A request of a session attached to a thread for its requester alone, as
 * the card only that requester sees in the thread. The session has no link.
 */
export type SurfaceOwnerPrompt = Omit<
  SurfacePendingPrompt,
  "sessionLinkId" | "requesterSlackUserId" | "mentionUserIds" | "events"
> & {
  /** The session's requester's Slack account: the card's one reader. */
  requesterSlackUserId: string;
  /** The servers the session used their accounts of, as its post will say. */
  accountServers: readonly string[];
};

/**
 * A request of a live linked session that a person can still settle, with
 * no outbox row yet: a permission or question a client can answer.
 */
export type SurfacePendingPrompt = SurfaceLinkedTurnTarget & {
  /** The session's parent conversation, as the outbox claim reads it. */
  conversationScope?: SurfaceConversationScope | null;
  /** The sources of the turn that asked. */
  sources: StoredSourceSet | null;
  /** That turn's public id; null with no sources. */
  sourcesTurn: number | null;
  /** The Slack account linked to whoever asked for the turn, if any. */
  requesterSlackUserId: string | null;
  /** Whom the card may call: that account first, then the colleagues it names. */
  mentionUserIds?: string[];
  prompt: AskedRequest;
  /**
   * For a question asked again after a reply about something else: the events
   * `SurfaceUnansweredTurn` has, of the turn so far. What the agent said of
   * that reply is in them, and no turn ends to post it.
   */
  events?: { type: string; payload: unknown }[];
};
