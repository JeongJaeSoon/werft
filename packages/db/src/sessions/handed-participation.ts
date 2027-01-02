import type { RequesterAuth } from "@werft-ai/contracts";
import type {
  AppendMessageInput,
  HandedReturn,
  TextAuthor,
  WokenBy,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import type { SessionInputParticipation } from "./input-participation.ts";
import { personTurn } from "./queue-keys.ts";

/** Where words come from: sessions, and turns and routines told of others'. */
export type WordsOf = {
  sessions: readonly string[];
  turns?: readonly string[];
  routines?: readonly string[];
};

/** What a turn that takes another agent's words is stored with. */
export type HandedInput = {
  /** Where those words were written. */
  wordsOf: WordsOf;
  /** The credential the person whose request it all began with came in on. */
  requesterAuth: RequesterAuth | null;
  /** The agents whose words it takes. */
  viaAgentIds: string[];
  /** Who wrote what those agents' turns read before they wrote. */
  textAuthors: TextAuthor[];
};

/**
 * Words the session's next turn takes. `taken` records that it did, once the
 * turn is stored: an input refused after they were read leaves them to take.
 */
export type HandedWords = HandedInput & {
  /** The session's turn that handed on what came back; null for an answer. */
  toldFor: number | null;
  taken(): Promise<void>;
};

export type HandedStart = HandedInput & {
  byAgentId: string;
  /** The giver's session; null when a conversation handed it. */
  fromSessionId: string | null;
};

/**
 * The part handed work has in the acceptance of the session that does it.
 * The acceptance holds no word of what a handoff is: it stores what `take`
 * answers with the session's row and tells `opened` its id, in the one
 * transaction that makes the session.
 */
export type HandedSessionParticipation = {
  /**
   * Holds the handoff to the transaction's end; null when it no longer waits
   * for a session (its giver was stopped, or its request deleted). Called
   * after the requester's rows are held and before the session's is made.
   */
  take(
    tx: Database,
    input: { workspaceId: string; handoffId: string },
  ): Promise<HandedStart | null>;
  opened(
    tx: Database,
    input: { handoffId: string; sessionId: string },
  ): Promise<void>;
  /**
   * The giver's answer goes into the session, whose row is held; null when
   * the handoff no longer waits for it.
   */
  answered(
    tx: Database,
    input: { sessionId: string; messageId: string },
  ): Promise<HandedWords | null>;
  /**
   * What came back goes into the session that handed the work on, whose row
   * is held; null when any of it changed or was told since it was read.
   */
  returned(
    tx: Database,
    input: { sessionId: string; returns: readonly HandedReturn[] },
  ): Promise<HandedWords | null>;
  /**
   * What the assistant sends in its person's name, as the input to a session
   * or the first of a new one of an agent's; null when the draft is not what
   * its person was shown any more, or went out already. `sent` records where
   * it went, once the turn that takes it is stored.
   */
  draft(
    tx: Database,
    input: {
      draftId: string;
      workspaceId: string;
      userId: string | null;
      to: { sessionId: string } | { agentId: string };
      message: string;
    },
  ): Promise<
    | (HandedInput & {
        sent(at: { sessionId: string; sequence: number }): Promise<void>;
      })
    | null
  >;
  /**
   * The assistant's session, whose row is held, hears that a session it asked
   * for so is over; null when it did already.
   */
  draftEnded(
    tx: Database,
    input: { sessionId: string; draftId: string },
  ): Promise<HandedWords | null>;
  /** What came back that woke a conversation's turn, which starts this input. */
  woke(tx: Database, turnId: string): Promise<HandedInput>;
  /** Everyone whose words the session was given, those who asked included. */
  heardIn(tx: Database, sessionId: string): Promise<TextAuthor[]>;
};

/** The part handed work has in a stop of the session that handed it on. */
export type HandingSessionParticipation = {
  /**
   * Ends what the session handed to other agents and still goes on, that
   * person's requests alone where `askedBy` names one: no answer of it comes.
   * Where the stop is of the turn `asked`, only what was handed on for that
   * message alone. One that came back by then is told still, unless the
   * session `forgets` what it was doing. Called with the session's row held;
   * true when any of it still went on.
   */
  handingSessionStopped(
    tx: Database,
    stop: {
      sessionId: string;
      askedBy: string | null;
      asked?: number;
      forgets?: true;
    },
  ): Promise<boolean>;
};

/** The part work that waits for an account has in a stop of its session. */
export type AccountWaitsParticipation = {
  /**
   * Has none of it go on by a connection until a person speaks, that person's
   * alone where `askedBy` names one, and only what the turn `asked` waits for
   * where the stop is of that turn. Called with the session's row held and
   * before the stop is written; how many would have gone on.
   */
  accountWaitsStopped(
    tx: Database,
    stop: { sessionId: string; askedBy: string | null; asked?: number },
  ): Promise<number>;
};

/** The part the reminders of the session's thread have in a stop of its work. */
export type RemindersParticipation = {
  /**
   * Has the reminders that wait for a person's words now (`waitsForWord`) say
   * nothing more until those: a turn one woke ends, and what it had yet to
   * post is taken back. Called with the session's row held, once the stop or
   * the denial is written.
   */
  remindersStopped(tx: Database, sessionId: string): Promise<void>;
};

/** The part what a session set for later has in the close of its work. */
export type ClosedWorkParticipation = {
  /**
   * Ends the thread's reminders that a stop of the work holds: nobody's words
   * reach them any more. Called with the session's row held, once it is
   * `closed`, wherever that is written (closed-session.test.ts).
   */
  workClosed(tx: Database, sessionId: string): Promise<void>;
};

/**
 * Only a person's own words go on from a session that stopped before it
 * answered; a bot's, a key's or a wait's turn, or one another agent's words
 * woke, waits for a person's.
 */
export const goesOnFromStop = (
  input: Pick<
    AppendMessageInput,
    | "continueTurn"
    | "wokenBy"
    | "handoffMessageId"
    | "handoffReturns"
    | "draftId"
    | "draftEndedId"
  >,
  askedBy: Parameters<typeof personTurn>[0],
): boolean =>
  input.continueTurn === undefined &&
  input.wokenBy === undefined &&
  input.handoffMessageId === undefined &&
  input.handoffReturns === undefined &&
  input.draftId === undefined &&
  input.draftEndedId === undefined &&
  personTurn(askedBy);

/** The words of another agent's an input is; undefined for any other input. */
export async function agentsWords(
  tx: Database,
  handedWork: HandedSessionParticipation,
  sessionId: string,
  input: Pick<
    AppendMessageInput,
    "handoffMessageId" | "handoffReturns" | "draftEndedId"
  >,
): Promise<HandedWords | null | undefined> {
  if (input.handoffMessageId !== undefined) {
    const messageId = input.handoffMessageId;
    return handedWork.answered(tx, { sessionId, messageId });
  }
  if (input.draftEndedId !== undefined) {
    const draftId = input.draftEndedId;
    return handedWork.draftEnded(tx, { sessionId, draftId });
  }
  if (input.handoffReturns === undefined) return undefined;
  return handedWork.returned(tx, { sessionId, returns: input.handoffReturns });
}

/**
 * The draft an input sends: to its session, or to a new one of the agent
 * `agentId`. Null once it may not go out; undefined for any other input.
 */
export async function draftSent(
  tx: Database,
  handedWork: HandedSessionParticipation,
  input: Pick<AppendMessageInput, "draftId" | "principal" | "message"> & {
    sessionId?: string;
  },
  agentId: string | null = null,
) {
  const { draftId, principal, message, sessionId } = input;
  if (draftId === undefined) return undefined;
  const actor = principal.actor;
  const to = sessionId !== undefined ? { sessionId } : agentId && { agentId };
  if (!actor?.workspaceId || !to) return null;
  const { workspaceId, userId } = actor;
  return handedWork.draft(tx, { draftId, workspaceId, userId, to, message });
}

/** The same of an input a conversation's turn starts, where such words woke it. */
export const wokeTheTurn = async (
  tx: Database,
  handedWork: HandedSessionParticipation,
  wokenBy: WokenBy | undefined,
): Promise<HandedInput | null> =>
  wokenBy?.method === "handoff_turn"
    ? handedWork.woke(tx, wokenBy.handoff_turn_id)
    : null;

/**
 * Whose words an input to a session says; undefined for a person's own. A turn
 * nobody wrote for says it in its own words, which hold what it was told of,
 * and a routine's run in the routine's.
 */
const wordsSaid = (
  {
    wokenBy,
    conversationTurnId,
    principal,
  }: Pick<AppendMessageInput, "wokenBy" | "conversationTurnId" | "principal">,
  handed: HandedInput | null | undefined,
): WordsOf | undefined => {
  const turn = wokenBy === undefined ? undefined : conversationTurnId;
  const routine = principal.actor?.routineId;
  if (turn === undefined && routine === undefined) return handed?.wordsOf;
  return {
    sessions: handed?.wordsOf.sessions ?? [],
    turns: [...(handed?.wordsOf.turns ?? []), ...(turn ? [turn] : [])],
    routines: routine === undefined ? [] : [routine],
  };
};

/**
 * Has the session, its row held, take the words its input says. What the turn
 * that opens a session was told of is asked through that turn, not given here.
 */
export const takeWordsSaid = (
  tx: Database,
  participation: Pick<SessionInputParticipation, "takeWords">,
  sessionId: string,
  input: Parameters<typeof wordsSaid>[0],
  handed: HandedInput | null | undefined,
): Promise<void> =>
  participation.takeWords(tx, sessionId, wordsSaid(input, handed));

/** The credential of someone whose request came through other agents, with those. */
export const passedThrough = ({
  requesterAuth,
  viaAgentIds,
}: HandedInput): RequesterAuth | null =>
  requesterAuth && {
    ...requesterAuth,
    // Words a person saw and sent themselves passed through nobody.
    ...(viaAgentIds.length > 0 && {
      via: viaAgentIds.map((agent_id) => ({ agent_id })),
    }),
  };

const needsPart = async (): Promise<never> => {
  throw new Error("handed work needs its own part in the acceptance");
};

/** The acceptance with nothing that hands work on: such an input is a mistake. */
export const withoutHandedWork: HandedSessionParticipation = {
  take: needsPart,
  opened: needsPart,
  answered: needsPart,
  returned: needsPart,
  draft: needsPart,
  draftEnded: needsPart,
  woke: needsPart,
  heardIn: needsPart,
};
