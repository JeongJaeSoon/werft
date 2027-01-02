import type { SessionId } from "@werft-ai/contracts";
import type { HandoffAsker } from "./handoff-store.ts";

/** Where the assistant sends its person's words: a session, or a new one of an agent. */
export type DraftTo = { sessionId: string } | { agentId: string };

/** A text not sent yet, as the sending of it needs it. */
export type OpenDraft = {
  id: string;
  to: DraftTo;
  /** The posts the session had read by the turn that prepared it. */
  sources: unknown;
};

export type PreparedDraft =
  /** `asks`: others read it there, so its person is shown it first. */
  | { outcome: "ready"; draft: OpenDraft; asks: boolean }
  /** This turn, or one it runs again, had sent the same there already. */
  | { outcome: "sent_before"; sessionId: SessionId }
  /** The turn is over, or a person stops it. */
  | { outcome: "stopped" }
  /** There is no such session, or it takes no words of the assistant's. */
  | { outcome: "not_found" };

/** A team's new session the assistant asked for, whose work is over. */
export type DraftReturn = {
  id: string;
  workspaceId: string;
  asker: HandoffAsker;
  /** The assistant's session that is told. */
  sessionId: SessionId;
  agentId: string;
  newSessionId: SessionId;
  /** It has waited so long that it is given up when refused again. */
  late: boolean;
};

/**
 * What the assistant would send in its person's name. The text itself is
 * never kept: only what tells another from it, and who read the place when
 * the person was shown it. A draft goes out once, in the transaction that
 * stores the input, and only while all of that still holds.
 */
export interface AssistantDraftStore {
  /** Whether it is a session with the assistant. */
  ofAssistant(sessionId: string): Promise<boolean>;
  prepare(input: {
    workspaceId: string;
    from: { sessionId: SessionId; turnSequence: number };
    asker: HandoffAsker;
    to: DraftTo;
    text: string;
  }): Promise<PreparedDraft>;
  /** One the session prepared; null for none of its own. */
  draftOf(
    sessionId: string,
    draftId: string,
  ): Promise<
    | { state: "open" | "changed" | "refused"; draft: OpenDraft }
    | { state: "sent"; sessionId: SessionId }
    | null
  >;
  /** The request its person allowed it on, whose card says what came of it. */
  allowed(draftId: string, requestId: string): Promise<void>;
  /** It did not go; its card says so. */
  notSent(draftId: string, why: "changed" | "refused"): Promise<void>;
  /** New sessions whose work is over and nobody was told. */
  returnsToTell(batch: {
    limit: number;
    lateAfterMs: number;
  }): Promise<DraftReturn[]>;
  giveUpReturn(draftId: string): Promise<void>;
}
