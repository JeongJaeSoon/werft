import type { RequesterAuth } from "@werft-ai/contracts";
import type { TextAuthor } from "@werft-ai/platform";
import type { Database } from "../queries.ts";

/** What a turn that does handed work is stored with, as its handoff says. */
export type HandedInput = {
  /** The credential the person whose request it all began with came in on. */
  requesterAuth: RequesterAuth | null;
  /** Who wrote what the giver's turn read before it wrote. */
  textAuthors: TextAuthor[];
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
  ): Promise<HandedInput | null>;
};

const needsPart = async (): Promise<never> => {
  throw new Error("handed work needs its own part in the acceptance");
};

/** The acceptance with nothing that hands work on: such an input is a mistake. */
export const withoutHandedWork: HandedSessionParticipation = {
  take: needsPart,
  opened: needsPart,
  answered: needsPart,
};
