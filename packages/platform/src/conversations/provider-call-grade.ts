import type {
  ConversationCallClass,
  ConversationTurnPriorityClass,
} from "@werft-ai/contracts";
import type { ProviderCallGrade } from "../limits/index.ts";

/** What a call's grade is read from: the turn, or the conversation call. */
export type ProviderCallGradeMaterial =
  | {
      call: "session";
      /** The attempt's running turn; null for none. */
      turn: { sentByPerson: boolean; fromPersonMessage: boolean } | null;
      /** The attempt has ended a turn: a call with none running comes between its turns. */
      attemptEndedTurn: boolean;
    }
  | {
      call: "conversation";
      /** Null on a call an image from before the class was kept issued. */
      callClass: ConversationCallClass | null;
      /** An m2 call's turn as its queue row reads; null for none. */
      priorityClass: ConversationTurnPriorityClass | null;
      /** It checks a session's answer, which is out by then. */
      checksAnswer?: boolean;
    };

/**
 * The one rule of a call's grade. First: a task turn a person sent, or one a
 * person's mention or DM handed on; a conversation turn a person called the
 * agent for, or a reply in a thread it took part in. Second: any other task
 * turn, a turn the agent took up from posts nobody addressed to it, one that
 * woke on a schedule nobody waits on, a session call between an attempt's
 * turns (the engine answering on its own, nobody waiting on it), and the
 * judgment, summary and answer check calls. What cannot be told is first, so a person is
 * never put behind for it: a session call before its attempt's first turn
 * ended among them. It sits here, not in limits, since limits knows no
 * caller.
 */
export function providerCallGrade(
  material: ProviderCallGradeMaterial,
): ProviderCallGrade {
  if (material.call === "session") {
    const turn = material.turn;
    if (turn === null) return material.attemptEndedTurn ? "second" : "first";
    return turn.sentByPerson || turn.fromPersonMessage ? "first" : "second";
  }
  if (
    material.checksAnswer ||
    material.callClass === "m1" ||
    material.callClass === "summary"
  ) {
    return "second";
  }
  return material.callClass === "m2" &&
    (material.priorityClass === "overheard" ||
      material.priorityClass === "scheduled")
    ? "second"
    : "first";
}
