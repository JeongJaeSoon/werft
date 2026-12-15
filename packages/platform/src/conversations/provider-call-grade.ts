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
    }
  | {
      call: "conversation";
      /** Null on a call an image from before the class was kept issued. */
      callClass: ConversationCallClass | null;
      /** An m2 call's turn as its queue row reads; null for none. */
      priorityClass: ConversationTurnPriorityClass | null;
    };

/**
 * The one rule of a call's grade. First: a task turn a person sent, or one a
 * person's mention or DM handed on; a conversation turn a person called the
 * agent for, or a reply in a thread it took part in. Second: any other task
 * turn, a turn the agent took up from posts nobody addressed to it, one that
 * woke on a schedule nobody waits on, and the judgment and summary calls. What cannot be told is first, so a person is
 * never put behind for it. It sits here, not in limits, since limits knows
 * no caller.
 */
export function providerCallGrade(
  material: ProviderCallGradeMaterial,
): ProviderCallGrade {
  if (material.call === "session") {
    const turn = material.turn;
    if (turn === null) return "first";
    return turn.sentByPerson || turn.fromPersonMessage ? "first" : "second";
  }
  if (material.callClass === "m1" || material.callClass === "summary") {
    return "second";
  }
  return material.callClass === "m2" &&
    (material.priorityClass === "overheard" ||
      material.priorityClass === "scheduled")
    ? "second"
    : "first";
}
