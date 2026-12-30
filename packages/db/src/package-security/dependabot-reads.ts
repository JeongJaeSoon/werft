import type {
  PackageFindingsStore,
  PackageSecurityStore,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { agentRepositories } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, sessionOutcomes } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  packageUpdateSessions,
  repositoryDependabotAlerts,
  repositoryLockfiles,
} from "./schema.ts";

/**
 * Has a row for every repository that agents use or sessions took packages
 * in, of one workspace or of all, and none for the others.
 */
async function trackRepositories(
  db: Database,
  workspaceId?: string,
): Promise<void> {
  const here = (of: SQL) =>
    workspaceId === undefined
      ? sql`true`
      : sql`${of}.workspace_id = ${workspaceId}::uuid`;
  await db.execute(sql`
    WITH used AS MATERIALIZED (
      SELECT u.workspace_id, u.repository_id FROM (
        ${agentRepositories}
        UNION SELECT l.workspace_id, l.repository_id FROM ${repositoryLockfiles} l
      ) u
      JOIN ${catalogRepositories} c ON c.id = u.repository_id
        AND c.removed_at IS NULL
      WHERE ${here(sql`u`)}
    ), unused AS (
      DELETE FROM ${repositoryDependabotAlerts} d
      WHERE ${here(sql`d`)} AND NOT EXISTS (SELECT 1 FROM used
        WHERE used.workspace_id = d.workspace_id
          AND used.repository_id = d.repository_id)
    )
    INSERT INTO ${repositoryDependabotAlerts}
      (workspace_id, repository_id, tried_at)
    SELECT workspace_id, repository_id, 'epoch'::timestamptz FROM used
    ORDER BY 1, 2 ON CONFLICT DO NOTHING`);
}

export async function askDependabotReads(
  db: Database,
  workspaceId: string,
): ReturnType<PackageSecurityStore["askDependabotReads"]> {
  await trackRepositories(db, workspaceId);
  // Sooner where a person may just have granted the permission.
  await db.execute(sql`
    UPDATE ${repositoryDependabotAlerts} AS d SET tried_at = 'epoch'
    WHERE d.workspace_id = ${workspaceId}::uuid
      AND d.tried_at <= now() - CASE WHEN d.state = 'not_permitted'
        THEN interval '1 minute' ELSE interval '10 minutes' END`);
}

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

export async function claimDependabotReads(
  db: Database,
  limit: number,
): ReturnType<PackageFindingsStore["claimDependabotReads"]> {
  await trackRepositories(db);
  const rows = rowsOf<{ workspace_id: string; repository_id: string }>(
    await db.execute(sql`
      UPDATE ${repositoryDependabotAlerts} AS d SET tried_at = now()
      FROM (
        SELECT d.workspace_id, d.repository_id
        FROM ${repositoryDependabotAlerts} d WHERE ${readDue}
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
            state: sql`CASE WHEN ${alerts.state} IN ('off', 'not_permitted')
              THEN ${alerts.state} ELSE 'failed' END`,
          }
        : { state, packages: [...packages] }),
    })
    .where(
      and(
        eq(alerts.workspaceId, workspaceId),
        eq(alerts.repositoryId, repositoryId),
      ),
    );
}
