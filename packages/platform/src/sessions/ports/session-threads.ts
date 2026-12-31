import type {
  ConversationId,
  ConversationKind,
  SessionId,
} from "@werft-ai/contracts";
import type { SessionViewer } from "./session-share-store.ts";

/** The conversation a session is a thread of. */
export type SessionThreadPlace = {
  conversationId: ConversationId;
  kind: ConversationKind;
};

/** The threads next to a session's own; null for none, or none one may see. */
export type SessionThreadLinks = {
  /** The ended thread it goes on from, and whether its words came along. */
  from: { sessionId: SessionId; carried: boolean } | null;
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
  /** The session that handed `sessionId` its work; null for none. */
  giverOf(ownerId: string, sessionId: string): Promise<SessionId | null>;
}
