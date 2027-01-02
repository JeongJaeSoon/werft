import type { EnvironmentPlanStore } from "@werft-ai/platform";
import { ENVIRONMENT_KEPT_MS } from "@werft-ai/platform";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import { agentRepositories } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  environmentBuildFiles,
  environmentBuilds,
  repositoryEnvironments,
} from "./schema.ts";

// What agents use and the catalog still has.
const used = sql`SELECT DISTINCT a.workspace_id, a.repository_id
  FROM (${agentRepositories}) a
  JOIN ${catalogRepositories} c ON c.id = a.repository_id AND c.removed_at IS NULL`;

export const createPostgresEnvironmentPlanStore = (
  db: Database,
): EnvironmentPlanStore => ({
  async track() {
    await db.execute(sql`
      WITH gone AS (
        DELETE FROM ${repositoryEnvironments} e
        WHERE (e.workspace_id, e.repository_id) NOT IN (${used})
      )
      INSERT INTO ${repositoryEnvironments} (workspace_id, repository_id, tried_at)
      SELECT u.workspace_id, u.repository_id, 'epoch'::timestamptz FROM (${used}) u
      ORDER BY 1, 2 ON CONFLICT DO NOTHING`);
  },

  async claimReads(limit) {
    // A push has a branch looked at at once; the ten minutes are for an
    // installation GitHub sends none to. One whose branch was changed in the
    // catalog is read anew.
    const rows = rowsOf<{
      workspace_id: string;
      repository_id: string;
      branch: string;
      commit_sha: string | null;
    }>(
      await db.execute(sql`
        UPDATE ${repositoryEnvironments} e SET tried_at = now()
        FROM (
          SELECT e.workspace_id, e.repository_id, c.branch,
            CASE WHEN e.branch = c.branch THEN e.commit_sha END AS commit_sha
          FROM ${repositoryEnvironments} e
          JOIN ${catalogRepositories} c ON c.id = e.repository_id AND c.removed_at IS NULL
          WHERE e.tried_at <= now() - interval '10 minutes'
            OR (e.branch <> c.branch AND e.tried_at <= now() - interval '1 minute')
          ORDER BY e.tried_at LIMIT ${limit}
          FOR UPDATE OF e SKIP LOCKED
        ) due
        WHERE e.workspace_id = due.workspace_id AND e.repository_id = due.repository_id
        RETURNING e.workspace_id, e.repository_id, due.branch, due.commit_sha`),
    );
    return rows.map((row) => ({
      workspaceId: row.workspace_id,
      repositoryId: row.repository_id,
      branch: row.branch,
      commitSha: row.commit_sha,
    }));
  },

  async savePlan({ workspaceId, repositoryId }, { branch, commitSha, plan }) {
    await db
      .update(repositoryEnvironments)
      .set({
        branch,
        commitSha,
        plan,
        wantedAt: sql`CASE WHEN ${repositoryEnvironments.plan} ->> 'hash' IS DISTINCT FROM ${plan.hash} THEN now() ELSE ${repositoryEnvironments.wantedAt} END`,
      })
      .where(
        and(
          eq(repositoryEnvironments.workspaceId, workspaceId),
          eq(repositoryEnvironments.repositoryId, repositoryId),
        ),
      );
  },

  async pushed({ repositoryId, ref }) {
    const woken = await db
      .update(repositoryEnvironments)
      .set({ triedAt: sql`'epoch'::timestamptz` })
      .where(
        inArray(
          repositoryEnvironments.repositoryId,
          db
            .select({ id: catalogRepositories.id })
            .from(catalogRepositories)
            .where(
              and(
                eq(catalogRepositories.githubRepositoryId, repositoryId),
                sql`'refs/heads/' || ${catalogRepositories.branch} = ${ref}`,
              ),
            ),
        ),
      )
      .returning({ id: repositoryEnvironments.repositoryId });
    return woken.length;
  },

  async forget() {
    // Kept: the latest, which says how the last preparation went, and the
    // newest that is ready while the repository is used.
    const gone = await db.execute(sql`
      DELETE FROM ${environmentBuilds} b
      WHERE b.released_at IS NOT NULL AND (
        NOT EXISTS (SELECT 1 FROM ${repositoryEnvironments} e
          WHERE e.workspace_id = b.workspace_id AND e.repository_id = b.repository_id
            AND (b.state <> 'ready'
              OR e.wanted_at > now() - ${ENVIRONMENT_KEPT_MS}::double precision * interval '1 millisecond'))
        OR EXISTS (SELECT 1 FROM ${environmentBuilds} newer
          WHERE newer.workspace_id = b.workspace_id AND newer.repository_id = b.repository_id
            AND newer.started_at > b.started_at
            AND (b.state <> 'ready' OR newer.state = 'ready')))
      RETURNING b.id`);
    return rowsOf(gone).length;
  },

  async unverified() {
    const rows = rowsOf<{
      workspace_id: string;
      repository_id: string;
      urls: string[];
      hosts: string[];
    }>(
      await db.execute(sql`
        SELECT b.workspace_id, b.repository_id, to_json(b.hosts) AS hosts,
          (SELECT coalesce(json_agg(f.url), '[]'::json) FROM ${environmentBuildFiles} f
            WHERE f.build_id = b.id AND f.verdict = 'unverified') AS urls
        FROM ${environmentBuilds} b
        JOIN ${repositoryEnvironments} e
          ON e.workspace_id = b.workspace_id AND e.repository_id = b.repository_id
        WHERE b.state = 'outside' AND (e.asked_at IS NULL OR e.asked_at <= b.started_at)
          AND NOT EXISTS (SELECT 1 FROM ${environmentBuilds} newer
            WHERE newer.workspace_id = b.workspace_id AND newer.repository_id = b.repository_id
              AND newer.started_at > b.started_at)`),
    );
    // A host with no file of its own was not seen past its name.
    return rows.flatMap(({ workspace_id, repository_id, urls, hosts }) => {
      const seen = new Set(urls.map((url) => new URL(url).hostname));
      return urls.length > 0 && hosts.every((host) => seen.has(host))
        ? [{ workspaceId: workspace_id, repositoryId: repository_id, urls }]
        : [];
    });
  },

  async ask({ workspaceId, repositoryId }) {
    await db
      .update(repositoryEnvironments)
      .set({ askedAt: DB_NOW })
      .where(
        and(
          eq(repositoryEnvironments.workspaceId, workspaceId),
          eq(repositoryEnvironments.repositoryId, repositoryId),
        ),
      );
  },

  async standing(ids) {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: environmentBuilds.id })
      .from(environmentBuilds)
      .where(
        and(
          inArray(environmentBuilds.id, [...ids]),
          inArray(environmentBuilds.state, ["running", "ready"]),
          isNull(environmentBuilds.discardedAt),
        ),
      );
    return new Set(rows.map(({ id }) => id));
  },

  async lost(stored, madeBefore) {
    await db.execute(sql`
      DELETE FROM ${environmentBuilds} b
      WHERE b.state = 'ready' AND b.released_at IS NOT NULL
        AND b.discarded_at IS NULL
        AND b.finished_at < ${madeBefore.toISOString()}::timestamptz
        AND b.id NOT IN (SELECT jsonb_array_elements_text(
          ${JSON.stringify(stored)}::jsonb)::uuid)`);
  },
});
