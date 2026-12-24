import { and, asc, desc, eq, lt, ne } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { queueMessages, sessions, turns } from "../schema.ts";
import { notBeforeInput } from "./cut-off-input.ts";

/**
 * The turn an attempt takes next, before it is handed out, with its session;
 * null when nothing waits. `prepended` is the failed turn before it, whose
 * input it may be delivered with (`cutOffInput`).
 */
export async function nextTurnOf(db: Database, sessionId: string) {
  const [next] = await db
    .select({ session: sessions, turn: turns })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .innerJoin(sessions, eq(sessions.id, queueMessages.sessionId))
    .where(
      and(
        eq(queueMessages.sessionId, sessionId),
        eq(queueMessages.kind, "message"),
      ),
    )
    .orderBy(asc(queueMessages.id))
    .limit(1);
  if (next === undefined) return null;
  const [before] = await db
    .select({ sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        lt(turns.sequence, next.turn.sequence),
        ne(turns.status, "cancelled"),
        notBeforeInput,
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  const prepended = before?.status === "failed" ? before.sequence : null;
  return { ...next, prepended };
}
