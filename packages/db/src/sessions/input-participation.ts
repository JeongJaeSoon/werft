import {
  type ConversationId,
  type ConversationTurnId,
  knownSurface,
  type SurfaceKind,
} from "@werft-ai/contracts";
import type {
  AcceptSessionInput,
  SessionInputOrigin,
  TextAuthor,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import type { turns } from "../schema.ts";
import type { WordsOf } from "./handed-participation.ts";
import type { TalkGiven } from "./schema-told-first.ts";
import type { SessionSourceParticipation } from "./source-participation.ts";

/**
 * What a turn is stored with of where its input came from. The acceptance
 * stores it as its surface gave it.
 */
export type TurnSources = (typeof turns.$inferSelect)["sources"];

/** The same, with who wrote what the turn is given beside its own input. */
export type TurnGiven = {
  sources: TurnSources;
  textAuthors: TextAuthor[];
  /** The talk before the message a session starts with, told with it. */
  talkBefore?: TalkGiven | undefined;
  /**
   * It is given what the agent wrote after hearing of work one not known to be
   * a member called for.
   */
  callerUnknown?: boolean;
  /** As the column; none where the whole message is its person's. */
  ownMessageLength?: number | null | undefined;
};

/** What a turn keeps of the place its input came from, as its surface gave it. */
export type TurnPlace = NonNullable<
  (typeof turns.$inferInsert)["slackMessage"]
>;

/**
 * An input's origin as its surface's part read it, once, when the
 * acceptance begins: everything the acceptance does for that input is done
 * with these values. `part` is the surface's own; the acceptance hands it
 * back to that part and looks into none of it.
 */
export type OriginRead<Part = unknown> = {
  /** Kept on the input's turn. */
  place: TurnPlace;
  /** Whether it carries what was read before it, into the turn's sources. */
  carriesSources: boolean;
  part: Part;
};

/** What the input of a new session brought from its surface: none, or its origin. */
export type StartFrom<Part = unknown> = OriginRead<Part> | undefined;

/** The same of an input to a session there is. */
export type InputFrom<Part = unknown> = {
  origin: OriginRead<Part> | undefined;
  /** As `AppendMessageInput.conversationTurnId`. */
  conversationTurnId: ConversationTurnId | undefined;
};

/** The chat thread of a session whose work ended, held for the next one. */
export type HeldThread<Thread = unknown> = {
  /** Where its surface puts a stop on work. */
  place: { team_id: string; channel_id: string };
  /** The thread's session now, or its last; null for one not made yet. */
  worksHere: string | null;
  /** Whether that one still has the thread. */
  open: boolean;
  /** The surface's own, handed back to it. */
  thread: Thread;
};

/**
 * The part the surface an input came from has in its acceptance: what it
 * refuses the input for, the locks it needs, and the rows it keeps beside
 * the turn. Each is called at one place of the acceptance's transaction,
 * which is where its work was when the acceptance did it itself; the order
 * of the refusals and of the locks is that order of calls.
 */
export type SessionInputParticipation<Part = unknown> = {
  /**
   * The input's origin read once, ahead of every other part, for a request
   * not answered as one sent before and whose origin passed the
   * acceptance's own checks (see originOf). Null when its surface is not this part's or the origin
   * cannot be read: the input is refused, and the transaction commits
   * nothing.
   */
  readOrigin(origin: SessionInputOrigin): OriginRead<Part> | null;
  /**
   * A new session: what its surface refuses the input for. Called after the
   * agent's own refusals and before the input is counted against a limit.
   * The locks it takes come after those refusals' and before the task
   * count's. `conflict`: the task `threadLinkId` was reserved for, or
   * `taskTurnId` decided on, ended, or was given up, since `linkTaskEnded` or
   * `turnTaskEnded` looked; read last, with all an emergency stop holds held
   * here.
   */
  startRefused(
    tx: Database,
    input: {
      workspaceId: string | null | undefined;
      releaseId: string | undefined;
      /** The start itself: which task it is for. */
      task: Pick<AcceptSessionInput, "threadLinkId" | "taskTurnId">;
      from: StartFrom<Part>;
      /** The thread it goes on in with no message there behind it. */
      inThread?: HeldThread["place"] | undefined;
      /** As `AcceptSessionInput.readBefore`. */
      readBefore?: unknown;
    },
  ): Promise<"source_deleted" | "emergency_stopped" | "conflict" | null>;
  /** A new session: what its first turn is stored with. */
  startSources(
    tx: Database,
    input: {
      workspaceId: string | null | undefined;
      sessionId: string;
      from: StartFrom<Part>;
      /** As `AcceptSessionInput.readBefore`. */
      readBefore?: unknown;
    },
  ): Promise<TurnGiven>;
  /**
   * An input to a session: whether what handed it on has ended otherwise
   * since. Right after a request sent again is answered.
   */
  handedOnEnded(tx: Database, from: InputFrom<Part>): Promise<boolean>;
  /**
   * A new session made for a chat thread: whether the thread's link has been
   * let go since. Under the idempotency lock its release takes too.
   */
  threadLinkGone(tx: Database, linkId: string): Promise<boolean>;
  /**
   * Whether the task the link was reserved for has ended with no session.
   * Holds what a give-up of it takes first, before the idempotency lock.
   */
  linkTaskEnded(tx: Database, linkId: string): Promise<boolean>;
  /** The same of the task the turn decided on (`taskTurnId`). */
  turnTaskEnded(tx: Database, turnId: string): Promise<boolean>;
  /** The locks the surface takes before the session's row is taken. */
  lockBeforeSession(
    tx: Database,
    input: { sessionId: string; from: InputFrom<Part> },
  ): Promise<void>;
  /** Whether the surface holds the session stopped, with its row held. */
  sessionHeld(tx: Database, sessionId: string): Promise<boolean>;
  /**
   * Whether what the input goes on with was stopped since it was taken up,
   * with the session's row held: a stop holds it too, so it either finds the
   * input queued or is found here.
   */
  goesOnStopped(tx: Database, from: InputFrom<Part>): Promise<boolean>;
  /**
   * What the session's new turn is stored with, or that a source it would
   * carry is gone. `from` is null for a turn of the platform's own.
   */
  inputSources(
    tx: Database,
    input: {
      workspaceId: string | null;
      sessionId: string;
      from: InputFrom<Part> | null;
      /** As `AcceptSessionInput.readBefore`. */
      readBefore?: unknown;
    },
  ): Promise<{ deleted: true } | { deleted: false; given: TurnGiven }>;
  /** As SessionSourceParticipation's, for a turn a person goes on from. */
  directSourceEditedSince: SessionSourceParticipation["directSourceEditedSince"];
  /**
   * Keeps the input where its surface keeps inputs, beside the turn just
   * written. `agentOf` reads the session's agent when the surface needs it.
   */
  takeInput(
    tx: Database,
    input: {
      workspaceId: string | null | undefined;
      agentOf: () => Promise<string | null>;
      sessionId: string;
      sequence: number;
      from: StartFrom<Part>;
    },
  ): Promise<void>;
  /** The input a task's first turn took, by its id, for the task's request. */
  taskInput(
    tx: Database,
    input: {
      releaseId: string;
      from: StartFrom<Part>;
      /** As `AcceptSessionInput.readBefore`. */
      readBefore?: unknown;
    },
  ): Promise<string | undefined>;
  /** A new session that is a thread of a talk from its start. */
  openThread(
    tx: Database,
    talkId: ConversationId,
    sessionId: string,
  ): Promise<void>;
  /**
   * A new session opened for a link its surface reserved before it: fills
   * the link's session, after everything else the acceptance writes. Throws
   * when the link is not there to take it, which commits nothing.
   */
  attachLink(
    tx: Database,
    input: { linkId: string; sessionId: string },
  ): Promise<void>;
  /**
   * The chat thread the ended `sessionId` worked in, for a session that goes
   * on there (`carry.thread.inChat`); null where there is none to go on in.
   * Before any session's row is held.
   */
  holdThread(tx: Database, sessionId: string): Promise<HeldThread | null>;
  /** Gives the session that goes on there the thread, as `attachLink`. */
  linkThread(
    tx: Database,
    input: {
      held: HeldThread;
      sessionId: string;
      releaseId: string;
      userId: string | null;
    },
  ): Promise<void>;
  /**
   * A new session a person's answer opens (`AcceptSessionInput.accountAskId`):
   * attaches it to that question's thread for them alone, after everything
   * else the acceptance writes. Throws when it cannot, which commits nothing.
   */
  attachAsked(
    tx: Database,
    input: { askId: string; sessionId: string; userId: string | null },
  ): Promise<void>;
  /**
   * The session, its row held, is given another agent's words: closes it to
   * whom those are closed to by now.
   */
  takeWords(
    tx: Database,
    sessionId: string,
    /** Absent where the input is of no agent's words. */
    of: WordsOf | undefined,
  ): Promise<void>;
};

/**
 * The part a surface has in putting a session back to work (a resume, a
 * start_fresh or retry_restore): whether it holds the session stopped.
 */
export type SessionHoldParticipation = Pick<
  SessionInputParticipation,
  "sessionHeld"
>;

/**
 * The input's origin as its surface's part reads it; undefined when it gives
 * none. One the acceptance does not take throws inside its transaction,
 * which then commits nothing: a surface this build does not know, another
 * than the request's, one its part cannot read, or one that carries what
 * was read before it into a new session that opens no task (`handedOn`
 * false). An append takes that with or without a turn that hands it on: a
 * reply carries the posts its turn takes together with none.
 */
export function originOf(
  participation: SessionInputParticipation,
  input: { origin?: SessionInputOrigin; channel?: SurfaceKind },
  given: { handedOn: boolean },
): OriginRead | undefined {
  const origin = input.origin;
  if (origin === undefined) return undefined;
  const surface = knownSurface(origin.surface);
  const read =
    surface !== null && surface === input.channel
      ? participation.readOrigin(origin)
      : null;
  if (read === null || (!given.handedOn && read.carriesSources)) {
    throw new Error(
      `the acceptance takes no input of this origin (${surface ?? "a surface this build does not know"})`,
    );
  }
  return read;
}

/** What a stop refuses the input for, with the session's row held. */
export async function inputStopped(
  tx: Database,
  participation: SessionInputParticipation,
  sessionId: string,
  from: InputFrom,
): Promise<{ outcome: "emergency_stopped" } | { outcome: "conflict" } | null> {
  if (await participation.sessionHeld(tx, sessionId)) {
    return { outcome: "emergency_stopped" };
  }
  return (await participation.goesOnStopped(tx, from))
    ? { outcome: "conflict" }
    : null;
}

const NEEDS_SURFACE =
  "an input from a surface needs that surface's part in the acceptance";

/**
 * The acceptance with no surface taking part: an input that names none is
 * accepted as it is, and one that brings anything from a surface is not
 * accepted at all. No turn it writes carries a source.
 */
export const withoutSurface: SessionInputParticipation = {
  readOrigin() {
    return null;
  },
  async startRefused(_tx, { from, readBefore }) {
    if (from !== undefined || readBefore !== undefined) {
      throw new Error(NEEDS_SURFACE);
    }
    return null;
  },
  async startSources() {
    return { sources: null, textAuthors: [] };
  },
  async handedOnEnded(_tx, from) {
    if (from.origin !== undefined || from.conversationTurnId !== undefined) {
      throw new Error(NEEDS_SURFACE);
    }
    return false;
  },
  async threadLinkGone() {
    throw new Error(NEEDS_SURFACE);
  },
  async linkTaskEnded() {
    throw new Error(NEEDS_SURFACE);
  },
  async turnTaskEnded() {
    throw new Error(NEEDS_SURFACE);
  },
  async lockBeforeSession() {},
  async sessionHeld() {
    return false;
  },
  async goesOnStopped() {
    return false;
  },
  async inputSources() {
    return { deleted: false, given: { sources: null, textAuthors: [] } };
  },
  async directSourceEditedSince() {
    return false;
  },
  async takeInput() {},
  async openThread() {
    throw new Error(NEEDS_SURFACE);
  },
  async attachLink() {
    throw new Error(NEEDS_SURFACE);
  },
  async holdThread() {
    return null;
  },
  async linkThread() {
    throw new Error(NEEDS_SURFACE);
  },
  async attachAsked() {
    throw new Error(NEEDS_SURFACE);
  },
  async taskInput() {
    return undefined;
  },
  async takeWords() {},
};
