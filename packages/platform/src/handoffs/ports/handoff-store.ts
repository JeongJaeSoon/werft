import type {
  HandoffEndReason,
  HandoffId,
  HandoffState,
  RequesterAuth,
  SessionId,
} from "@werft-ai/contracts";
import type { TextAuthor } from "../../sessions/index.ts";
import type { EndingWork } from "../../sessions/ports/session-endings.ts";
import type { ToldChannels } from "../../sessions/ports/session-unit-of-work.ts";
import type { HandingTurn } from "../handoff-rules.ts";

/** A Slack post that asked for work, as kept with it: no `text` once deleted. */
export type AskedPost = {
  team_id: string | null;
  channel_id: string | null;
  ts: string | null;
  text?: string;
};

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
      /** The tries of the same input before this turn, which decided nothing. */
      earlierTurnIds: readonly string[];
      /** The `ts` of the Slack post that asked for what the turn does. */
      sourceTs: string;
      /** That post and those it was asked with; null where none is known. */
      askedPosts: AskedPost[] | null;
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
  /** The turn knows what the turn it runs again handed on, and means more. */
  again?: boolean;
};

/** One piece of a session's work, done by its own agent in another session. */
export type WorkPiece = { title: string; request: HandoffWriting };

/** As `HandedOn`, of all of the pieces or of none. */
export type SplitInto =
  /** `before`: the turn, or the one it runs again, had split it already. */
  | {
      outcome: "split";
      pieces: { id: HandoffId; title: string | null }[];
      before: boolean;
    }
  | { outcome: "repeats" }
  | { outcome: "stopped" };

export type HandedOn =
  | { outcome: "handed"; id: HandoffId }
  /** The two said the same to each other too often since a person wrote. */
  | { outcome: "repeats" }
  /** The giver's turn is over, or a person stops it or started it over. */
  | { outcome: "stopped" }
  /** The turn runs one again that was cut off after it handed that agent these. */
  | {
      outcome: "handed_before";
      earlier: { id: HandoffId; title: string | null }[];
    };

/** A handoff whose session is to be opened, held by its lease until then. */
export type HandoffToOpen = {
  id: HandoffId;
  workspaceId: string;
  giverAgentId: string;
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
  giverAgentId: string;
  receiverAgentId: string;
  sessionId: SessionId;
  asker: HandoffAsker;
  /** Null once what it was written from is deleted. */
  text: string | null;
  sources: unknown;
  /** It has waited so long that no more tries are made. */
  late: boolean;
};

/** A call refused in another agent's session: its tool, never what it was for. */
export type DeniedCall = { tool: string; by: string | null };

/** An answer kept back unread, and the session a person can read it in. */
export type UncheckedAnswer = { sessionId: SessionId };

/** What came back of one handoff, as the giver is told of it once. */
export type HandoffReturnRef = {
  id: HandoffId;
  state: "asking" | "held" | "ended";
  /** What the receiver wrote with it; null for an end that says no word. */
  messageId: string | null;
  /** What the message was written from is deleted, and its words with it. */
  emptied: boolean;
  /** Someone who reads the giver's answers now may not see what it was made of. */
  notForAll: boolean;
};

export type HandoffBack = HandoffReturnRef & {
  title: string | null;
  receiverAgentId: string;
  receiverAgentName: string | null;
  endReason: HandoffEndReason | null;
  /**
   * What nobody could confirm of its work outside, where it failed as it was
   * cut off midway; null for any other end.
   */
  cutOff: readonly EndingWork[] | null;
  /** The call a person refused, which ended its work; unset: none did. */
  denied?: DeniedCall | undefined;
  /** The session whose answer could not be checked for secrets; unset: none. */
  unchecked?: UncheckedAnswer | undefined;
  /** It answered, and its work was lost before it was saved; unset: no. */
  unsaved?: true | undefined;
  /** Null without a message, for an emptied one and for one `notForAll`. */
  text: string | null;
  sources: unknown;
};

/**
 * One made beside those that come back: still going, or over. The giver was
 * told of one over, but for one `to_tell`, whose result waits for the rest.
 */
export type HandoffBeside = {
  id: HandoffId;
  title: string | null;
  is: "going_on" | "to_tell" | "done" | "not_done";
};

/** What wakes the turn's giver now, of all the handoffs that turn made. */
export type HandoffReturns = {
  workspaceId: string;
  sessionId: SessionId;
  giverAgentId: string;
  /** The giver's turn that handed the work on. */
  turnSequence: number;
  asker: HandoffAsker;
  /** At least one. */
  back: HandoffBack[];
  /** That turn's other handoffs. */
  others: HandoffBeside[];
  /** They have waited so long that no more tries are made. */
  late: boolean;
};

/** A handoff that ended with its giver's stop, whose own session goes on. */
export type StoppedHandoff = { id: HandoffId; sessionId: SessionId };

/** What a writing did. `not_open`: the handoff waits for no such word now. */
export type HandoffWritten =
  | { outcome: "written"; state: HandoffState }
  | { outcome: "not_open" };

/**
 * The same of the giver's answer. `told_elsewhere`: its turn was told of
 * channels that some who may see the work may not read. `not_asker`: the turn
 * is not one of the person whose request began the work; `first` the first
 * time that is found of the question.
 */
export type HandoffAnswered =
  | HandoffWritten
  | { outcome: "told_elsewhere" }
  | { outcome: "not_asker"; first: boolean };

/**
 * Work handed from one agent to another, and what the two write about it.
 * What the pass takes up in batches it asks for until a batch is empty: each
 * one it is given waits a while before it is given again, so one that nothing
 * can be done for yet keeps no other back.
 */
export interface HandoffStore {
  /**
   * Records the handoff once for its turn and key; again, the one there is.
   * A turn that runs a cut-off one again is given that one's too.
   */
  hand(input: NewHandoff): Promise<HandedOn>;
  /**
   * Records the pieces a session's turn splits its work into, all at once and
   * once for the turn: again, whatever is asked, those there are.
   */
  split(
    input: Omit<
      NewHandoff,
      "receiverAgentId" | "title" | "request" | "again"
    > & { pieces: readonly WorkPiece[] },
  ): Promise<SplitInto>;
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
   * work's result, or why there is none. Work that waits for an answer ends
   * once its session is over. Those it looked at.
   */
  settleEnded(limit: number): Promise<HandoffId[]>;
  /**
   * Ends work whose question has had no answer for `afterMs`: `not_answered`.
   * Those it looked at.
   */
  endUnanswered(input: {
    limit: number;
    afterMs: number;
  }): Promise<HandoffId[]>;
  /**
   * Ends what sessions handed on that have closed since, or lost the message
   * they rest on: `giver_stopped`, as a stop of the giver itself ends it.
   * Those it looked at.
   */
  stopWorkOfEndedGivers(limit: number): Promise<HandoffId[]>;
  /** The handoffs a giver's stop ended whose session has yet to end too. */
  stoppedToEnd(limit: number): Promise<StoppedHandoff[]>;
  /** The session of a handoff its giver's stop ended is over as well. */
  stoppedEnded(id: HandoffId): Promise<void>;
  /**
   * What came back to sessions that no turn of theirs has taken, once the
   * turn that handed it on is over and the session takes input; by turn, as
   * `returnsDue` says. `late` once the oldest is older than `lateAfterMs`.
   */
  returnsToTell(input: {
    limit: number;
    lateAfterMs: number;
  }): Promise<HandoffReturns[]>;
  /** Who reads the places the session's answers land in, as last heard. */
  readersOf(sessionId: SessionId): Promise<HandingTurn["readers"]>;
  /**
   * The giver will not take these: an end counts as told, and work that
   * waits for its word ends with `reason`. The thread of `unconfirmed`, the
   * giver's session, hears once that who reads there was never confirmed.
   */
  giveUpReturns(
    back: readonly HandoffReturnRef[],
    reason: HandoffEndReason,
    unconfirmed?: SessionId,
  ): Promise<void>;
  /** The giver's thread hears, once for its turn, that they wait for its budget. */
  tellReturnsWaitForBudget(
    returns: Pick<HandoffReturns, "sessionId" | "turnSequence">,
  ): Promise<void>;
  /** The receiver asks the giver something, from the turn it runs. */
  ask(sessionId: SessionId, writing: HandoffWriting): Promise<HandoffWritten>;
  /** The receiver says it cannot do the work. */
  decline(
    sessionId: SessionId,
    writing: HandoffWriting,
  ): Promise<HandoffWritten>;
  /**
   * The giver answers what the receiver asked, in a turn of the person whose
   * request began the work. `personWroteAt` is set for a turn that person's
   * own message began, the only one a held handoff takes an answer of.
   */
  answer(
    id: HandoffId,
    input: {
      giverAgentId: string;
      giver: HandoffGiver;
      /** Whose request the turn carries out; null where no person is known. */
      askerUserId: string | null;
      personWroteAt: Date | null;
      /** As `NewHandoff.toldChannels`, now. */
      toldChannels: ToldChannels | null;
      writing: HandoffWriting;
    },
  ): Promise<HandoffAnswered>;
}
