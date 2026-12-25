import type {
  HandoffEndReason,
  HandoffId,
  HandoffMessageKind,
  HandoffState,
  SessionId,
} from "@werft-ai/contracts";
import type { ToldChannels } from "../../sessions/ports/session-unit-of-work.ts";
import type { HandingTurn } from "../handoff-rules.ts";
import type { HandoffAsker } from "./handoff-store.ts";

/** The session and attempt a tool call's grant names. */
export type HandoffCall = { sessionId: string; attemptId: string };

/** The turn a tool call is made in. */
export type CallingTurn = {
  workspaceId: string;
  agentId: string;
  sessionId: SessionId;
  sequence: number;
  facts: HandingTurn;
  /** Whose request the turn carries out; null where no person began it. */
  asker: HandoffAsker | null;
  /** When a person last wrote to the session. */
  personWroteAt: Date;
  /** The channels the session was told of; null for none but its own. */
  toldChannels: ToldChannels | null;
};

/** Work a session handed on, as its own agent reads it. */
export type GivenHandoff = {
  id: HandoffId;
  title: string | null;
  receiverAgentName: string | null;
  state: HandoffState;
  endReason: HandoffEndReason | null;
  /** The last thing the other agent wrote; null for nothing yet. */
  word: {
    kind: HandoffMessageKind;
    /** A turn of the session took it, so what it was written from counts there. */
    told: boolean;
    /** Null once what it was written from is deleted. */
    text: string | null;
  } | null;
};

/** What the tools read of the session that calls them. */
export interface HandoffCallStore {
  /** Whether another agent handed the session its work. */
  isHanded(sessionId: string): Promise<boolean>;
  /**
   * The turn the attempt runs; null for none, and for one that a person is
   * stopping or started over.
   */
  callingTurn(call: HandoffCall): Promise<CallingTurn | null>;
  /** What the session handed on, the newest first; one of them by `id`. */
  givenBy(sessionId: string, id?: HandoffId): Promise<GivenHandoff[]>;
}
