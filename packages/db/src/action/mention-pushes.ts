import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes, turns } from "../schema.ts";
import { knownState } from "./push-state.ts";

/**
 * What the session pushed in the repository in the turns that go on for the
 * comment on GitHub, as someone asked, where it is known that GitHub took it.
 * Of a ref that was there: what it held, and what it was given.
 */
export async function pushesForMention(
  db: Database,
  at: { sessionId: string; mentionId: string; repositoryId: string },
): Promise<{ ref: string; from: string; to: string }[]> {
  return await db
    .select({
      ref: sessionPushes.ref,
      from: sql<string>`${sessionPushes.previousCommit}`,
      to: sql<string>`${sessionPushes.commit}`,
    })
    .from(sessionPushes)
    .innerJoin(
      turns,
      and(
        eq(turns.sessionId, sessionPushes.sessionId),
        eq(turns.sequence, sessionPushes.turnSequence),
      ),
    )
    .where(
      and(
        eq(sessionPushes.sessionId, at.sessionId),
        eq(sessionPushes.repositoryId, at.repositoryId),
        eq(knownState, "pushed"),
        isNotNull(sessionPushes.previousCommit),
        isNotNull(sessionPushes.commit),
        sql`${turns.requesterAuth} -> 'root' ->> 'mention_id' = ${at.mentionId}`,
        sql`(${turns.requesterAuth} ->> 'unasked') IS DISTINCT FROM 'true'`,
      ),
    );
}
