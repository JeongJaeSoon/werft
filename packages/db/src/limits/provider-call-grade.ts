import type { ConversationCallId } from "@werft-ai/contracts";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { conversationCalls } from "../schema.ts";

/**
 * What a conversation call's grade (providerCallGrade) is read from: its
 * class, for an m2 call its turn, and whether it checks a session's answer.
 * Null for no such call.
 */
export async function conversationCallGradeFacts(
  db: Database,
  id: ConversationCallId,
) {
  const [row] = await db
    .select({
      callClass: conversationCalls.callClass,
      checksAnswer: sql<boolean>`${conversationCalls.checkedSessionId} IS NOT NULL`,
      turnId: conversationCalls.conversationTurnId,
    })
    .from(conversationCalls)
    .where(eq(conversationCalls.id, id));
  return row ?? null;
}

/**
 * What a one-call token's call stands in the provider's line by: a call a
 * grant could still take (peekAuthorize), else null.
 */
export async function conversationCallLineFacts(
  db: Database,
  tokenHash: Uint8Array,
) {
  const c = conversationCalls;
  const [row] = await db
    .select({
      id: c.id,
      connectionId: c.connectionId,
      model: c.model,
      callClass: c.callClass,
      checkedSessionId: c.checkedSessionId,
      callKey: c.callKey,
      agentId: c.agentId,
    })
    .from(c)
    .where(
      and(
        eq(c.tokenHash, tokenHash),
        inArray(c.state, ["reserved", "in_flight"]),
        gt(c.expiresAt, DB_NOW),
      ),
    )
    .limit(1);
  return row ?? null;
}
