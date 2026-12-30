import type { PackageSessions, SessionViewer } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { sessionRepositoryAttachments, sessions } from "../schema.ts";
import { sessionCleanedUp, type TitleReader } from "../sessions/index.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";

const LISTED_SESSIONS = 100;

/** What the screen shows of what conversations and routines keep. */
export type PackageSecurityParts = {
  /** The session's title as a reader is served it. */
  servedTitle(session: "sessions", reader: TitleReader): SQL;
  /** The row of the routine that updates the repository's packages. */
  updatesRoutine(workspaceId: string, repositoryId: SQL): SQL;
};

/**
 * Whether `viewer` is shown the session the enclosing query reads from
 * `sessions`, asked of many of them at once.
 */
export const shownTo = (db: Database, viewer: SessionViewer): SQL =>
  sql`(${sessionVisibleTo(db, viewer, "view_session", true)} AND NOT ${sessionCleanedUp(sessions.id)})`;

/**
 * The repositories the session the enclosing query reads from `sessions` is
 * connected to, one row each.
 */
export const sessionRepositories: SQL = sql`
  SELECT id AS repository_id
  FROM unnest(${sessions.attachedRepositoryIds} || ${sessions.repositoryId}) id
  WHERE id IS NOT NULL
  UNION
  SELECT a.repository_id FROM ${sessionRepositoryAttachments} a
  WHERE a.session_id = ${sessions.id} AND a.status = 'attached'`;

/**
 * The sessions of `of`, rows of (session_id, at): those the viewer sees, the
 * latest first, and only how many of the workspace's others there are. One
 * that was deleted or hidden is in neither.
 */
export async function readPackageSessions(
  db: Database,
  reader: { workspaceId: string; viewer: SessionViewer },
  of: SQL,
  { servedTitle }: PackageSecurityParts,
): Promise<PackageSessions> {
  const rows = rowsOf<{
    session_id: string | null;
    title: string | null;
    agent_id: string | null;
    at: Date | string;
    seen: number;
    hidden: number;
  }>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
      WITH took AS (
        SELECT ${sessions.id} AS id, max(t.at) AS at,
          bool_or(${sessionVisibleTo(db, reader.viewer, "view_session", true)}) AS seen
        FROM (${of}) t
        JOIN ${sessions} ON ${sessions.id} = t.session_id
        WHERE ${sessions.ownerId} = ${reader.workspaceId}
          AND NOT ${sessionCleanedUp(sessions.id)}
        GROUP BY ${sessions.id}
      )
      SELECT listed.*, n.seen, n.hidden
      FROM (
        SELECT count(*) FILTER (WHERE seen)::int AS seen,
          count(*) FILTER (WHERE NOT seen)::int AS hidden FROM took
      ) n
      LEFT JOIN LATERAL (
        SELECT ${sessions.id} AS session_id, took.at,
          ${servedTitle("sessions", { db, viewer: reader.viewer })} AS title,
          ${agentIdOfRelease(sessions.agentReleaseId)} AS agent_id
        FROM took JOIN ${sessions} ON ${sessions.id} = took.id
        WHERE took.seen
        ORDER BY took.at DESC, took.id LIMIT ${LISTED_SESSIONS}
      ) listed ON true
      ORDER BY listed.at DESC, listed.session_id`),
    ),
  );
  return {
    sessions: rows.flatMap((row) =>
      row.session_id === null
        ? []
        : [
            {
              sessionId: row.session_id,
              title: row.title,
              agentId: row.agent_id,
              at: new Date(row.at),
            },
          ],
    ),
    sessionCount: rows[0]?.seen ?? 0,
    hiddenSessionCount: rows[0]?.hidden ?? 0,
  };
}
