import {
  type PackageSecurityStore,
  packageKey,
  type RepositoryUpdateRow,
  type SessionViewer,
  type VulnerablePackage,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { agentIdOfRelease } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { openPullRequest } from "./package-findings-store.ts";
import {
  type PackageSecurityParts,
  sessionRepositories,
  shownTo,
} from "./package-sessions.ts";
import {
  packageUpdateSessions,
  repositoryLockfiles,
  repositoryVulnerablePackages,
  sessionPackageVersions,
} from "./schema.ts";

type Row = {
  repository_id: string;
  name: string;
  last_agent_id: string | null;
  packages:
    | (VulnerablePackage & { taken: [name: string, version: string][] })[]
    | null;
  session: {
    session_id: string;
    title: string | null;
    agent_id: string | null;
    status: string;
    checks: NonNullable<RepositoryUpdateRow["session"]>["checks"];
    pull_request: { number: number; url: string } | null;
  } | null;
  automatic: RepositoryUpdateRow["automatic"];
};

// Registries and lockfiles may spell one name in more than one way. This
// finds every candidate, and `packageKey` then tells which are the same.
const looseName = (name: SQL) =>
  sql`regexp_replace(lower(${name}), '[-_.]+', '-', 'g')`;

/**
 * The repositories whose lockfiles are read and that a session the viewer
 * sees took packages in, with the vulnerable versions those sessions took and
 * the lockfiles still hold. What any other session did is in none of it.
 */
export async function readRepositoryUpdates(
  db: Database,
  {
    workspaceId,
    viewer,
    repositoryId,
  }: Parameters<PackageSecurityStore["updates"]>[0],
  parts: PackageSecurityParts,
): Promise<RepositoryUpdateRow[]> {
  const rows = rowsOf<Row>(
    await db.execute(sql`
      WITH shown AS MATERIALIZED (
        SELECT ${sessions.id}, r.repository_id, ${sessions.createdAt},
          ${agentIdOfRelease(sessions.agentReleaseId)} AS agent_id
        FROM ${sessions} CROSS JOIN LATERAL (${sessionRepositories}) r
        WHERE ${sessions.ownerId} = ${workspaceId}
          AND ${repositoryId === undefined ? sql`true` : sql`r.repository_id = ${repositoryId}`}
          AND EXISTS (SELECT 1 FROM ${sessionPackageVersions} v
            WHERE v.session_id = ${sessions.id})
          AND ${shownTo(db, viewer)}
      ), listed AS (
        SELECT l.repository_id,
          (array_agg(shown.agent_id ORDER BY shown.created_at DESC, shown.id)
            FILTER (WHERE shown.agent_id IS NOT NULL))[1] AS last_agent_id
        FROM shown JOIN ${repositoryLockfiles} l
          ON l.repository_id = shown.repository_id
          AND l.workspace_id = ${workspaceId}::uuid
          AND l.commit_sha IS NOT NULL
        GROUP BY l.repository_id
      ), taken AS (
        SELECT DISTINCT p.repository_id, p.registry, p.name, p.version,
          v.name AS taken_name, v.version AS taken_version
        FROM ${repositoryVulnerablePackages} p
        JOIN shown ON shown.repository_id = p.repository_id
        JOIN ${sessionPackageVersions} v ON v.session_id = shown.id
          AND v.registry = p.registry
          AND ${looseName(sql`v.name`)} = ${looseName(sql`p.name`)}
        WHERE p.workspace_id = ${workspaceId}::uuid
      )
      SELECT listed.repository_id, listed.last_agent_id,
        CASE WHEN c.owner = '' THEN c.id ELSE c.owner || '/' || c.name END AS name,
        (SELECT jsonb_agg(jsonb_build_object(
            'registry', p.registry, 'name', p.name, 'version', p.version,
            'severity', p.severity, 'fixed', p.fixed,
            'advisories', p.advisories, 'taken', t.taken))
          FROM ${repositoryVulnerablePackages} p
          JOIN (SELECT registry, name, version,
              jsonb_agg(jsonb_build_array(taken_name, taken_version)) AS taken
            FROM taken WHERE taken.repository_id = listed.repository_id
            GROUP BY registry, name, version) t
            ON t.registry = p.registry AND t.name = p.name
            AND t.version = p.version
          WHERE p.workspace_id = ${workspaceId}::uuid
            AND p.repository_id = listed.repository_id) AS packages,
        (${updateSession(db, viewer, workspaceId, parts)}) AS session,
        (${parts.updatesRoutine(workspaceId, sql`listed.repository_id`)}) AS automatic
      FROM listed JOIN ${catalogRepositories} c ON c.id = listed.repository_id
      WHERE c.removed_at IS NULL`),
  );
  return rows.map((row) => ({
    repositoryId: row.repository_id,
    name: row.name,
    lastAgentId: row.last_agent_id,
    packages: (row.packages ?? []).flatMap(({ taken, ...one }) => {
      const key = packageKey(one.registry, one.name, one.version);
      return taken.some((of) => packageKey(one.registry, ...of) === key)
        ? [one]
        : [];
    }),
    session: row.session && {
      sessionId: row.session.session_id,
      title: row.session.title,
      agentId: row.session.agent_id,
      status: row.session.status,
      checks: row.session.checks,
      pullRequest: row.session.pull_request,
    },
    automatic: row.automatic,
  }));
}

export async function updateUnderWay(
  db: Database,
  workspaceId: string,
  repositoryId: string,
): Promise<boolean> {
  const [row] = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM ${packageUpdateSessions} u
      JOIN ${sessions} ON ${sessions.id} = u.session_id
      WHERE u.repository_id = ${repositoryId}
        AND ${sessions.ownerId} = ${workspaceId}
        AND (${sessions.status} IN ('queued','running','needs_input')
          OR EXISTS (${openPullRequest()}))
      LIMIT 1`),
  );
  return row !== undefined;
}

export async function recordUpdateSession(
  db: Database,
  sessionId: string,
  repositoryId: string,
): Promise<void> {
  await db
    .insert(packageUpdateSessions)
    .values({ sessionId, repositoryId })
    .onConflictDoNothing();
}

/**
 * The session to show for the updates of `listed`: of those the viewer sees,
 * the latest with an open pull request, or else the latest.
 */
const updateSession = (
  db: Database,
  viewer: SessionViewer,
  workspaceId: string,
  { servedTitle }: PackageSecurityParts,
): SQL => sql`
  SELECT jsonb_build_object('session_id', ${sessions.id},
    'title', ${servedTitle("sessions")},
    'agent_id', ${agentIdOfRelease(sessions.agentReleaseId)},
    'status', ${sessions.status}, 'checks', u.checks,
    'pull_request', CASE WHEN o.url IS NOT NULL THEN
      jsonb_build_object('number', o.external_id::bigint, 'url', o.url) END)
  FROM ${packageUpdateSessions} u
  JOIN ${sessions} ON ${sessions.id} = u.session_id
  LEFT JOIN LATERAL (${openPullRequest()}) o ON true
  WHERE u.repository_id = listed.repository_id
    AND ${sessions.ownerId} = ${workspaceId} AND ${shownTo(db, viewer)}
  ORDER BY (o.url IS NOT NULL) DESC, u.started_at DESC, u.session_id LIMIT 1`;
