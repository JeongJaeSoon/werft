import type {
  PackageFindingsStore,
  PackageSecurityStore,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { agentRepositories } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, sessionOutcomes, sessions } from "../schema.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { sessionRepositories, shownTo } from "./package-sessions.ts";
import {
  packageUpdateSessions,
  repositoryDependabotAlerts,
  sessionPackageVersions,
} from "./schema.ts";

/** The repositories of `used` still in the catalog, each to be read now. */
const toRead = (used: SQL) => sql`
  INSERT INTO ${repositoryDependabotAlerts} AS d
    (workspace_id, repository_id, tried_at)
  SELECT u.workspace_id, u.repository_id, 'epoch'::timestamptz
  FROM (${used}) u
  JOIN ${catalogRepositories} c ON c.id = u.repository_id
    AND c.removed_at IS NULL
  ORDER BY 1, 2 ON CONFLICT (workspace_id, repository_id)`;

/** What the viewer's screen has: what agents use, and what sessions they see took packages in. */
export async function askDependabotReads(
  db: Database,
  { workspaceId, viewer }: Parameters<PackageSecurityStore["updates"]>[0],
): ReturnType<PackageSecurityStore["askDependabotReads"]> {
  // Sooner where a person may just have granted the permission, or the first
  // read never came to an end.
  await withoutJit(db, (tx) =>
    tx.execute(sql`
      ${toRead(sql`
        SELECT * FROM (${agentRepositories}) a
        WHERE a.workspace_id = ${workspaceId}::uuid
        UNION
        SELECT ${workspaceId}::uuid, r.repository_id
        FROM ${sessions} CROSS JOIN LATERAL (${sessionRepositories}) r
        WHERE ${sessions.ownerId} = ${workspaceId}
          AND EXISTS (SELECT 1 FROM ${sessionPackageVersions} v
            WHERE v.session_id = ${sessions.id} OFFSET 0)
          AND ${shownTo(db, viewer)}`)}
      DO UPDATE SET tried_at = 'epoch'
      WHERE d.tried_at <= now() - CASE
        WHEN d.state = 'not_permitted' THEN interval '1 minute'
        WHEN d.state IS NULL THEN interval '2 minutes'
        ELSE interval '10 minutes' END`),
  );
}

const usedByAgent = () =>
  sql`(d.workspace_id, d.repository_id) IN (${agentRepositories})`;

// Daily, hourly while there is no answer, and soon after a pull request that
// updates the repository was merged.
const readDue = sql`(d.tried_at <= now() - interval '1 day'
  OR (d.tried_at <= now() - interval '1 hour'
    AND (d.state IS NULL OR d.state = 'failed'))
  OR (d.tried_at <= now() - interval '1 minute' AND EXISTS (
    SELECT 1 FROM ${packageUpdateSessions} u
    JOIN ${sessionOutcomes} o ON o.session_id = u.session_id
      AND o.repository_id = u.repository_id
    WHERE u.repository_id = d.repository_id AND o.state = 'merged'
      AND o.merged_at > d.answered_at)))`;

/**
 * One no agent uses is read only as someone asks who sees a session that does,
 * and is kept an hour.
 */
export async function claimDependabotReads(
  db: Database,
  limit: number,
): ReturnType<PackageFindingsStore["claimDependabotReads"]> {
  await db.execute(sql`
    WITH gone AS (
      DELETE FROM ${repositoryDependabotAlerts} d
      WHERE NOT EXISTS (SELECT 1 FROM ${catalogRepositories} c
          WHERE c.id = d.repository_id AND c.removed_at IS NULL)
        OR (d.tried_at > 'epoch' AND d.tried_at <= now() - interval '1 hour'
          AND NOT ${usedByAgent()})
    )
    ${toRead(sql`SELECT DISTINCT * FROM (${agentRepositories}) a`)} DO NOTHING`);
  const rows = rowsOf<{ workspace_id: string; repository_id: string }>(
    await db.execute(sql`
      UPDATE ${repositoryDependabotAlerts} AS d SET tried_at = now()
      FROM (
        SELECT d.workspace_id, d.repository_id
        FROM ${repositoryDependabotAlerts} d
        WHERE d.tried_at = 'epoch' OR (${readDue} AND ${usedByAgent()})
        ORDER BY d.tried_at LIMIT ${limit} FOR UPDATE SKIP LOCKED
      ) due
      WHERE d.workspace_id = due.workspace_id
        AND d.repository_id = due.repository_id
      RETURNING d.workspace_id, d.repository_id`),
  );
  return rows.map((row) => ({
    workspaceId: row.workspace_id,
    repositoryId: row.repository_id,
  }));
}

export async function releaseDependabotRead(
  db: Database,
  ...[{ workspaceId, repositoryId }]: Parameters<
    PackageFindingsStore["releaseDependabotRead"]
  >
): Promise<void> {
  await db.execute(sql`
    UPDATE ${repositoryDependabotAlerts} SET tried_at = 'epoch'
    WHERE workspace_id = ${workspaceId}::uuid
      AND repository_id = ${repositoryId}`);
}

export async function saveDependabotAlerts(
  db: Database,
  ...[{ workspaceId, repositoryId }, state, packages = []]: Parameters<
    PackageFindingsStore["saveDependabotAlerts"]
  >
): Promise<void> {
  const alerts = repositoryDependabotAlerts;
  await db
    .update(alerts)
    .set({
      answeredAt: DB_NOW,
      ...(state === "failed"
        ? {
            state: sql`CASE WHEN ${alerts.state} = 'not_permitted'
              THEN ${alerts.state} ELSE 'failed' END`,
          }
        : {
            state,
            packages: [...packages],
            readAt: state === "read" ? DB_NOW : null,
          }),
    })
    .where(
      and(
        eq(alerts.workspaceId, workspaceId),
        eq(alerts.repositoryId, repositoryId),
      ),
    );
}
