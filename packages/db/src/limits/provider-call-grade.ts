import type { ConversationCallId } from "@werft-ai/contracts";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { conversationCalls } from "../schema.ts";

/**
 * What a conversation call's grade (providerCallGrade) is read from: its
 * class and, for an m2 call, its turn. Null for no such call.
 */
export async function conversationCallGradeFacts(
  db: Database,
  id: ConversationCallId,
) {
  const [row] = await db
    .select({
      callClass: conversationCalls.callClass,
      turnId: conversationCalls.conversationTurnId,
    })
    .from(conversationCalls)
    .where(eq(conversationCalls.id, id));
  return row ?? null;
}
