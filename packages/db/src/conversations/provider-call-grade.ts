import type { ConversationCallId } from "@werft-ai/contracts";
import { type ProviderCallGrade, providerCallGrade } from "@werft-ai/platform";
import { conversationCallGradeFacts } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { attemptEndedTurn, runningTurnPersonFlags } from "../sessions/index.ts";
import { turnPriorityClassOf } from "./conversation-turn-queue.ts";

/**
 * A model call's grade (providerCallGrade) as its rows read now: a session
 * call by the turn its attempt runs, or with none by whether the attempt
 * ended one, a conversation call by its class and, for an m2 call, its
 * turn's queue row. It sits here, not in limits, since limits may not read
 * the conversation turn queue.
 */
export async function providerCallGradeOf(
  db: Database,
  call:
    | { sessionId: string; attemptId: string }
    | { conversationCallId: ConversationCallId },
): Promise<ProviderCallGrade> {
  if ("sessionId" in call) return (await sessionCallGrade(db, call)).grade;
  const facts = await conversationCallGradeFacts(db, call.conversationCallId);
  const turnId = facts?.turnId ?? null;
  return providerCallGrade({
    call: "conversation",
    callClass: facts?.callClass ?? null,
    checksAnswer: facts?.checksAnswer ?? false,
    priorityClass:
      turnId === null ? null : await turnPriorityClassOf(db, turnId),
  });
}

/** A session call's grade, with the turn its attempt runs (null for none). */
export async function sessionCallGrade(
  db: Database,
  attempt: { sessionId: string; attemptId: string },
) {
  const turn = await runningTurnPersonFlags(db, attempt);
  const ended = turn === null && (await attemptEndedTurn(db, attempt));
  const grade = providerCallGrade({
    call: "session",
    turn,
    attemptEndedTurn: ended,
  });
  return { turn, grade };
}
