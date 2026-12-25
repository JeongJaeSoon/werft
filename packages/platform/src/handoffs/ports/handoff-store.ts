import type {
  HandoffEndReason,
  HandoffId,
  HandoffState,
  RequesterAuth,
  SessionId,
} from "@werft-ai/contracts";
import type { TextAuthor } from "../../sessions/index.ts";
import type { ToldChannels } from "../../sessions/ports/session-unit-of-work.ts";

/**
 * The turn that hands work on, or answers a question about it. What a
 * session's turn read is on its own row; a conversation's says it here.
 */
export type HandoffGiver =
  | { at: "session"; sessionId: SessionId; turnSequence: number }
  | {
      at: "conversation";
      conversationId: string;
      topicId: string;
      turnId: string;
      /** Who may see what begins there; null for the agent's own share. */
      shareScope: "private" | "private_channel" | null;
      /** The Slack messages the turn read, as a turn's `sources`. */
      sources: unknown;
      /** Who wrote what the turn was given. */
      textAuthors: readonly TextAuthor[];
    };

/**
 * What a turn writes to the other agent. `key` names the writing within its
 * turn: a turn run again writes it once.
 */
export type HandoffWriting = { text: string; key: string };

export type HandoffAsker = { userId: string; auth: RequesterAuth | null };

export type NewHandoff = {
  workspaceId: string;
  giverAgentId: string;
  receiverAgentId: string;
  giver: HandoffGiver;
  /** The person whose request began the work, and what they came in on. */
  asker: HandoffAsker;
  /** When a person last wrote to the giver. */
  personWroteAt: Date;
  /** The channels the giver's turn was told of; null for none but its own. */
  toldChannels: ToldChannels | null;
  title: string;
  request: HandoffWriting;
};

export type HandedOn =
  | { outcome: "handed"; id: HandoffId }
  /** The two said the same to each other too often since a person wrote. */
  | { outcome: "repeats" };

/** A handoff whose session is to be opened, held by its lease until then. */
export type HandoffToOpen = {
  id: HandoffId;
  workspaceId: string;
  giverAgentName: string | null;
  receiverAgentId: string;
  asker: HandoffAsker;
  title: string | null;
  /** Null once what it was written from is deleted. */
  request: string | null;
  sources: unknown;
  conversationId: string | null;
  shareScope: "private" | "private_channel" | null;
  toldChannels: ToldChannels | null;
};

/** An answer of the giver's that the receiver's session has not taken yet. */
export type HandoffAnswer = {
  id: HandoffId;
  messageId: string;
  workspaceId: string;
  giverAgentName: string | null;
  sessionId: SessionId;
  asker: HandoffAsker;
  /** Null once what it was written from is deleted. */
  text: string | null;
  sources: unknown;
  /** It has waited so long that no more tries are made. */
  late: boolean;
};

/** What a writing did. `not_open`: the handoff waits for no such word now. */
export type HandoffWritten =
  | { outcome: "written"; state: HandoffState }
  | { outcome: "not_open" };

/** Work handed from one agent to another, and what the two write about it. */
export interface HandoffStore {
  /** Records the handoff once for its turn and key; again, the one there is. */
  hand(input: NewHandoff): Promise<HandedOn>;
  /** The handoffs whose session is due, each leased to this caller. */
  claimToOpen(input: {
    limit: number;
    leaseMs: number;
  }): Promise<HandoffToOpen[]>;
  /**
   * Counts a try to open that failed for now and has it tried again. True
   * once that makes `limit.tries` over `limit.afterMs`: it ended instead.
   */
  openFailed(
    id: HandoffId,
    input: { againInMs: number; limit: { tries: number; afterMs: number } },
  ): Promise<boolean>;
  /** Ends a handoff that is not ended yet; false for one that is. */
  end(id: HandoffId, reason: HandoffEndReason): Promise<boolean>;
  /** The answers no session has taken; `late` once older than `lateAfterMs`. */
  answersToTake(input: {
    limit: number;
    lateAfterMs: number;
  }): Promise<HandoffAnswer[]>;
  /**
   * Writes back what the receivers' ended turns came to, once for each: the
   * work's result, or why there is none.
   */
  settleEnded(limit: number): Promise<HandoffId[]>;
  /** The receiver asks the giver something, from the turn it runs. */
  ask(sessionId: SessionId, writing: HandoffWriting): Promise<HandoffWritten>;
  /** The receiver says it cannot do the work. */
  decline(
    sessionId: SessionId,
    writing: HandoffWriting,
  ): Promise<HandoffWritten>;
  /**
   * The giver answers what the receiver asked. `personWroteAt` is set for an
   * answer of a person's turn, the only one a held handoff takes.
   */
  answer(
    id: HandoffId,
    input: {
      giverAgentId: string;
      giver: HandoffGiver;
      personWroteAt: Date | null;
      writing: HandoffWriting;
    },
  ): Promise<HandoffWritten>;
}
