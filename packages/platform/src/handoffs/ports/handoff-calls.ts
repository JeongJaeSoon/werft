import type {
  HandoffEndReason,
  HandoffId,
  HandoffMessageKind,
  HandoffState,
  SessionId,
} from "@werft-ai/contracts";
import type { EndingWork } from "../../sessions/ports/session-endings.ts";
import type { ToldChannels } from "../../sessions/ports/session-unit-of-work.ts";
import type { HandingTurn } from "../handoff-rules.ts";
import type {
  DeniedCall,
  HandoffAsker,
  HandoffGiver,
  UncheckedAnswer,
} from "./handoff-store.ts";

/** The session and attempt a tool call's grant names. */
export type HandoffCall = { sessionId: string; attemptId: string };

/** The turn a tool that gives work is called in. */
export type GivingTurn = {
  workspaceId: string;
  agentId: string;
  giver: HandoffGiver;
  facts: HandingTurn;
  /** Whose request the turn carries out; null where no person began it. */
  asker: HandoffAsker | null;
  /** When a person last wrote there. */
  personWroteAt: Date;
  /** The channels the turn was told of; null for none but its own. */
  toldChannels: ToldChannels | null;
};

/** The same of a session's turn. */
export type CallingTurn = GivingTurn & {
  sessionId: SessionId;
  sequence: number;
};

/** Where an agent handed work on from: a session, or a conversation's topic. */
export type HandingFrom = { sessionId: string } | { topicId: string };

/** Work handed on, as the agent that did reads it. */
export type GivenHandoff = {
  id: HandoffId;
  title: string | null;
  receiverAgentName: string | null;
  state: HandoffState;
  endReason: HandoffEndReason | null;
  /** As `HandoffBack.cutOff`. */
  cutOff: readonly EndingWork[] | null;
  /** Its worker is silent, and long since nobody has seen it gone. */
  unconfirmed: boolean;
  /** As `HandoffBack.denied`. */
  denied?: DeniedCall | undefined;
  /** As `HandoffBack.unchecked`. */
  unchecked?: UncheckedAnswer | undefined;
  /** As `HandoffBack.unsaved`. */
  unsaved?: true | undefined;
  /** The posts the title was written from, as a turn's `sources`. */
  titleSources: unknown;
  /** The other channels the work was told of; null for none. */
  toldChannels: ToldChannels | null;
  /** The last thing the other agent wrote; null for nothing yet. */
  word: {
    kind: HandoffMessageKind;
    /** A turn there took it, or none ever will. */
    told: boolean;
    /** As `HandoffBack.notForAll`. */
    notForAll: boolean;
    /** Null once what it was written from is deleted, and where `notForAll`. */
    text: string | null;
    /** The posts it was written from. */
    sources: unknown;
  } | null;
};

/** What the tools read of the place they are called in. */
export interface HandoffCallStore {
  /** Whether another agent handed the session its work. */
  isHanded(sessionId: string): Promise<boolean>;
  /**
   * Whether the session's work may be done in pieces: not the assistant's, a
   * DM's or one person's alone, where nobody else would see what became of it.
   */
  maySplit(sessionId: string): Promise<boolean>;
  /** Whether it is a person's own session attached to a Slack thread. */
  isThreadAttached(sessionId: string): Promise<boolean>;
  /**
   * The turn the attempt runs; null for none, and for one that a person is
   * stopping or started over.
   */
  callingTurn(call: HandoffCall): Promise<CallingTurn | null>;
  /** What was handed on from there, the newest first; one of them by `id`. */
  givenBy(from: HandingFrom, id?: HandoffId): Promise<GivenHandoff[]>;
  /**
   * Keeps that a session, or a conversation's turn, is told what the agents
   * these were handed to wrote, before it is: work of theirs closed to guests
   * for a package update closes to them what the reader leaves too.
   */
  toldOf(
    reader: { sessionId: string } | { turnId: string },
    ids: readonly HandoffId[],
  ): Promise<void>;
}
