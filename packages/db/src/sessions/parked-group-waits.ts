import { type ApprovalBar, approvalBar } from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import {
  createPostgresOutsiderReads,
  createPostgresSessionShareStore,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { pendingRequests } from "../schema.ts";

/**
 * What keeps people from answering what the turn waits on. None while a
 * question is open in it, which an outsider may answer.
 */
export async function groupApprovalBar(
  db: Database,
  {
    workspaceId,
    sessionId,
    turnRowId,
  }: { workspaceId: string; sessionId: string; turnRowId: number },
): Promise<ApprovalBar | undefined> {
  const [question] = await db
    .select({ one: sql<number>`1` })
    .from(pendingRequests)
    .where(
      and(
        eq(pendingRequests.turnId, turnRowId),
        eq(pendingRequests.kind, "question"),
        isNull(pendingRequests.answeredAt),
      ),
    )
    .limit(1);
  if (question !== undefined) return undefined;
  return approvalBar(
    {
      sessions: createPostgresSessionShareStore(db),
      outsiders: createPostgresOutsiderReads(db),
    },
    { workspaceId, sessionId },
  );
}

/**
 * SQL: a request the clock parked on the session (on the turn, when one is
 * named) is still unanswered, and the session is still paused on it by the
 * platform, not by a person.
 */
export const parkedGroupWaits = (
  sessionId: SQL,
  turnRowId?: SQL,
): SQL => sql`EXISTS (
  SELECT 1 FROM pending_requests pr
  JOIN sessions s ON s.id = pr.session_id
  WHERE pr.session_id = ${sessionId}
    ${turnRowId === undefined ? sql`` : sql`AND pr.turn_id = ${turnRowId}`}
    AND pr.park_at IS NOT NULL
    AND pr.parked_at IS NOT NULL
    AND pr.resolved_at IS NULL
    AND s.admission_state = 'paused'
    AND s.pause_reason = 'awaiting_input'
)`;

/**
 * SQL: how the turns a park cut short stand in the session `s`. `open`, one
 * still goes on: with its answer, or once whoever paused the session resumes
 * it. `lapsed`, nobody answered in time, and nothing but a person's act
 * carries them on. Null, no turn is left parked.
 */
export const parkStanding = (session: "s") => {
  const s = sql.raw(session);
  return sql<"open" | "lapsed" | null>`(
    SELECT CASE
      WHEN count(*) = 0 THEN NULL
      WHEN ${s}.admission_state = 'paused'
        AND ${s}.pause_reason = 'awaiting_input'
        AND bool_and(pr.answered_at IS NULL
          AND (pr.settled_outcome IS NOT DISTINCT FROM 'expired'
            OR pr.expires_at <= statement_timestamp()))
        THEN 'lapsed'
      ELSE 'open' END
    FROM pending_requests pr
    WHERE pr.session_id = ${s}.id AND pr.parked_at IS NOT NULL
      AND pr.settled_outcome IS DISTINCT FROM 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM turn_continuations c
        WHERE c.parked_turn_id = pr.turn_id))`;
};
