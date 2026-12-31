import type {
  ConversationId,
  ConversationKind,
  ConversationTopicId,
  SessionId,
  ThreadNotCarried,
} from "@werft-ai/contracts";
import type { SessionViewer } from "./session-share-store.ts";

/** The conversation a session is a thread of. */
export type SessionThreadPlace = {
  conversationId: ConversationId;
  kind: ConversationKind;
  agentId: string;
  /** Null for a session its conversation has no thread for. */
  topicId: ConversationTopicId | null;
  team: { id: string; name: string } | null;
  channel: { id: string; name: string | null } | null;
};

/** The threads next to a session's own; null for none, or none one may see. */
export type SessionThreadLinks = {
  /** The ended thread it goes on from, and why its words did not come along. */
  from: { sessionId: SessionId; notCarried: ThreadNotCarried | null } | null;
  /** The newest that goes on from it. */
  next: SessionId | null;
};

export interface SessionThreadStore {
  /** Null for a session no conversation asked for, or none of the owner's. */
  placeOf(
    ownerId: string,
    sessionId: string,
  ): Promise<SessionThreadPlace | null>;
  linksOf(
    sessionId: string,
    viewer: SessionViewer,
  ): Promise<SessionThreadLinks>;
  /**
   * Whether another agent handed the session its work, and from which session:
   * whoever sees the one sees the other. Null for one that was handed none.
   */
  handedOf(sessionId: string): Promise<{ giver: SessionId | null } | null>;
  /**
   * Whether all who will see a new session of the conversation, one's own DM
   * or a team's talk, may read what was said in this one.
   */
  wordsStay(sessionId: string, kind: "dm" | "team"): Promise<boolean>;
}
