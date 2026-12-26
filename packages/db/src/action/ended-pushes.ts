import { and, asc, eq, gte, inArray, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessionPushes, turns } from "../schema.ts";

/**
 * How far a push got, for one whose session has ended. `lost`: it was sent and
 * nobody learned its end, which GitHub can tell of a branch. `unknown`: the
 * same of a tag, which GitHub is not asked about.
 */
export type EndedPush = {
  id: string;
  state: "open" | "done" | "not_done" | "lost" | "unknown";
  repositoryId: string;
  /** `refs/heads/<branch>` or `refs/tags/<tag>`. */
  ref: string;
  /** Null when the push deleted the ref. */
  commit: string | null;
  /** The turn that pushed; null when it is not known. */
  turnId: number | null;
};

/**
 * Whether the platform may still be sending it: an end is written as soon as
 * it is known, and a send that says nothing for this long is given up.
 */
const underWay = sql<boolean>`(${sessionPushes.state} = 'sent' AND ${sessionPushes.sentAt} > now() - interval '5 minutes')`;

/** The session's pushes `ids` names, and those sent since `since`. */
export async function endedPushesOf(
  db: Database,
  at: { sessionId: string; ids: readonly string[]; since: Date },
): Promise<EndedPush[]> {
  return db
    .select({
      id: sessionPushes.id,
      state: sql<EndedPush["state"]>`CASE
        WHEN ${underWay} THEN 'open'
        WHEN ${sessionPushes.state} = 'pushed' THEN 'done'
        WHEN ${sessionPushes.state} = 'refused' THEN 'not_done'
        WHEN ${sessionPushes.ref} LIKE 'refs/heads/%' THEN 'lost'
        ELSE 'unknown' END`,
      repositoryId: sessionPushes.repositoryId,
      ref: sessionPushes.ref,
      commit: sessionPushes.commit,
      turnId: turns.id,
    })
    .from(sessionPushes)
    .leftJoin(
      turns,
      and(
        eq(turns.sessionId, sessionPushes.sessionId),
        eq(turns.sequence, sessionPushes.turnSequence),
      ),
    )
    .where(
      and(
        eq(sessionPushes.sessionId, at.sessionId),
        or(
          inArray(sessionPushes.id, [...at.ids]),
          gte(sessionPushes.sentAt, at.since),
        ),
      ),
    )
    .orderBy(asc(sessionPushes.sentAt), asc(sessionPushes.id));
}

/** Of the session's pushes, those the platform may still be sending. */
export async function openPushIdsOf(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const rows = await db
    .select({ id: sessionPushes.id })
    .from(sessionPushes)
    .where(and(eq(sessionPushes.sessionId, sessionId), underWay));
  return rows.map((row) => row.id);
}
