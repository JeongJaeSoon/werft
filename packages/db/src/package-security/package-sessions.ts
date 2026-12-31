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

const NO_SESSIONS: PackageSessions = {
  sessions: [],
  sessionCount: 0,
  hiddenSessionCount: 0,
};

/**
 * The sessions of `of`, rows of (session_id, at): those the viewer sees, the
 * latest first, and only how many of the workspace's others there are. One
 * that was deleted or hidden is in neither.
 */
export async function readPackageSessions(
  db: Database,
  reader: { workspaceId: string; viewer: SessionViewer },
  of: SQL,
  parts: PackageSecurityParts,
): Promise<PackageSessions> {
  const read = await readSessionsOfPackages(
    db,
    reader,
    sql`SELECT '' AS key, it.* FROM (${of}) it`,
    parts,
  );
  return read("");
}

/** The same of many packages at once: `of` has the text `key` of each row. */
export async function readSessionsOfPackages(
  db: Database,
  reader: { workspaceId: string; viewer: SessionViewer },
  of: SQL,
  { servedTitle }: PackageSecurityParts,
): Promise<(key: string) => PackageSessions> {
  const rows = rowsOf<{
    key: string;
    session_id: string | null;
    title: string | null;
    agent_id: string | null;
    at: Date | string;
    seen: number;
    hidden: number;
  }>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
      WITH given AS (
        SELECT t.key, t.session_id AS id, max(t.at) AS at
        FROM (${of}) t GROUP BY t.key, t.session_id
      ), shown AS MATERIALIZED (
        SELECT ${sessions.id} AS id,
          ${sessionVisibleTo(db, reader.viewer, "view_session", true)} AS seen
        FROM ${sessions}
        WHERE ${sessions.id} IN (SELECT id FROM given)
          AND ${sessions.ownerId} = ${reader.workspaceId}
          AND NOT ${sessionCleanedUp(sessions.id)}
      ), took AS (
        SELECT given.*, shown.seen, row_number() OVER (
          PARTITION BY given.key, shown.seen ORDER BY given.at DESC, given.id
        ) AS place
        FROM given JOIN shown ON shown.id = given.id
      )
      SELECT n.*, listed.*
      FROM (
        SELECT key, count(*) FILTER (WHERE seen)::int AS seen,
          count(*) FILTER (WHERE NOT seen)::int AS hidden
        FROM took GROUP BY key
      ) n
      LEFT JOIN LATERAL (
        SELECT ${sessions.id} AS session_id, took.at,
          ${servedTitle("sessions", { db, viewer: reader.viewer })} AS title,
          ${agentIdOfRelease(sessions.agentReleaseId)} AS agent_id
        FROM took JOIN ${sessions} ON ${sessions.id} = took.id
        WHERE took.key = n.key AND took.seen AND took.place <= ${LISTED_SESSIONS}
      ) listed ON true
      ORDER BY listed.at DESC, listed.session_id`),
    ),
  );
  const read = new Map<string, PackageSessions>();
  for (const row of rows) {
    const of = read.get(row.key) ?? {
      sessions: [],
      sessionCount: row.seen,
      hiddenSessionCount: row.hidden,
    };
    read.set(row.key, of);
    if (row.session_id === null) continue;
    of.sessions.push({
      sessionId: row.session_id,
      title: row.title,
      agentId: row.agent_id,
      at: new Date(row.at),
    });
  }
  return (key) => read.get(key) ?? NO_SESSIONS;
}
