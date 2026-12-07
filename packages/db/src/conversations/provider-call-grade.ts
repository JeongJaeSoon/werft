import type { ConversationCallId } from "@werft-ai/contracts";
import { type ProviderCallGrade, providerCallGrade } from "@werft-ai/platform";
import { conversationCallGradeFacts } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { runningTurnPersonFlags } from "../sessions/index.ts";
import { turnPriorityClassOf } from "./conversation-turn-queue.ts";

/**
 * A model call's grade (providerCallGrade) as its rows read now: a session
 * call by the turn its attempt runs, a conversation call by its class and,
 * for an m2 call, its turn's queue row. It sits here, not in limits, since
 * limits may not read the conversation turn queue.
 */
export async function providerCallGradeOf(
  db: Database,
  call:
    | { sessionId: string; attemptId: string }
    | { conversationCallId: ConversationCallId },
): Promise<ProviderCallGrade> {
  if ("sessionId" in call) {
    const turn = await runningTurnPersonFlags(db, call);
    return providerCallGrade({ call: "session", turn });
  }
  const facts = await conversationCallGradeFacts(db, call.conversationCallId);
  const turnId = facts?.turnId ?? null;
  return providerCallGrade({
    call: "conversation",
    callClass: facts?.callClass ?? null,
    priorityClass:
      turnId === null ? null : await turnPriorityClassOf(db, turnId),
  });
}
