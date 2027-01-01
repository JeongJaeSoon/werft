import {
  type DependabotPackage,
  type DependabotReads,
  type PackageSecurityStore,
  packageKey,
  type RepositoryUpdateRow,
  type SessionViewer,
  type VulnerablePackage,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { openToChannel } from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import { agentRepositories, repositoriesOfAgents } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, sessions } from "../schema.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { openPullRequest } from "./package-findings-store.ts";
import {
  type PackageSecurityParts,
  sessionRepositories,
  shownTo,
} from "./package-sessions.ts";
import {
  packageUpdateSessions,
  packageVersions,
  repositoryDependabotAlerts,
  repositoryLockfiles,
  repositoryVulnerablePackages,
  sessionPackageVersions,
} from "./schema.ts";

type Row = {
  repository_id: string;
  name: string;
  last_agent_id: string | null;
  judged: boolean;
  lockfiles_unread: boolean;
  packages: VulnerablePackage[] | null;
  alerts: DependabotPackage[] | null;
  alerts_from: string | null;
  under_way: boolean;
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

const repositoryName = sql`CASE WHEN c.owner = '' THEN c.id ELSE c.owner || '/' || c.name END`;

/**
 * The rows `wanted`: the vulnerable versions the lockfiles hold, each by every
 * spelling a session took it under. Matched against the versions taken at all,
 * a session's own being many times as many.
 */
async function wantedVersions(
  db: Database,
  workspaceId: string,
  repositoryId?: string,
): Promise<SQL> {
  const candidates = rowsOf<{
    repository_id: string;
    registry: string;
    name: string;
    version: string;
    taken_name: string;
    taken_version: string;
  }>(
    await db.execute(sql`
      SELECT p.repository_id, p.registry, p.name, p.version,
        v.name AS taken_name, v.version AS taken_version
      FROM ${repositoryVulnerablePackages} p
      JOIN ${catalogRepositories} c ON c.id = p.repository_id
        AND c.removed_at IS NULL
      JOIN ${packageVersions} v ON v.registry = p.registry
        AND ${looseName(sql`v.name`)} = ${looseName(sql`p.name`)}
      WHERE p.workspace_id = ${workspaceId}::uuid
        AND ${repositoryId === undefined ? sql`true` : sql`p.repository_id = ${repositoryId}`}`),
  );
  const same = candidates.filter(
    (one) =>
      packageKey(one.registry, one.name, one.version) ===
      packageKey(one.registry, one.taken_name, one.taken_version),
  );
  return sql`wanted AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(${JSON.stringify(same)}::jsonb) AS w
      (repository_id text, registry text, name text, version text,
        taken_name text, taken_version text))`;
}

// What asks for a session's packages stops at the first row that answers.
// `OFFSET 0` and `IS TRUE` keep it asked a row at a time over hashed lists: as joins they would read
// every version of every session.

/** Whether a session of `took` that is `which` took the wanted version `w`. */
const tookWanted = (which: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM ${sessionPackageVersions} v
  WHERE v.registry = w.registry AND v.name = w.taken_name
    AND v.version = w.taken_version
    AND ((v.session_id, w.repository_id) IN (
      SELECT took.id, took.repository_id FROM took WHERE ${which})) IS TRUE
  OFFSET 0)`;

/** Whether the session of the row of `took` took any wanted version. */
const tookAnyWanted = sql`EXISTS (
  SELECT 1 FROM ${sessionPackageVersions} v
  WHERE v.session_id = took.id
    AND ((took.repository_id, v.registry, v.name, v.version) IN (
      SELECT w.repository_id, w.registry, w.taken_name, w.taken_version
      FROM wanted w)) IS TRUE
  OFFSET 0)`;

/** Whether the lockfiles `l` were read whole and checked against a list. */
const judgedLockfiles = sql`(l.whole AND l.checked_sha256 IS NOT NULL)`;

/** Whether some of the lockfiles `l`, or all, were tried and not read. */
const unreadLockfiles = sql`(NOT l.whole
  OR (l.commit_sha IS NULL AND l.tried_at > 'epoch'))`;

/** The sessions that took a wanted version `w`, as rows of `v`. */
const takers = sql`JOIN ${sessionPackageVersions} v
  ON v.registry = w.registry AND v.name = w.taken_name
  AND v.version = w.taken_version`;

const packagesOf = (which: SQL): SQL => sql`(
  SELECT jsonb_agg(jsonb_build_object(
      'registry', p.registry, 'name', p.name, 'version', p.version,
      'severity', p.severity, 'fixed', p.fixed, 'advisories', p.advisories))
  FROM ${repositoryVulnerablePackages} p WHERE ${which})`;

/**
 * The repositories whose lockfiles are read and that a session the viewer
 * sees took packages in, with the vulnerable versions those sessions took and
 * the lockfiles still hold, and those whose Dependabot alerts are read that
 * such a session or an agent uses. Of any other session it says only how many
 * took one, of whichever repository, and that one is at a repository's updates
 * now.
 */
export function readRepositoryUpdates(
  db: Database,
  {
    workspaceId,
    viewer,
    repositoryId,
  }: Parameters<PackageSecurityStore["updates"]>[0],
  parts: PackageSecurityParts,
): ReturnType<PackageSecurityStore["updates"]> {
  return withoutJit(db, async (tx) => {
    const wanted = await wantedVersions(tx, workspaceId, repositoryId);
    const [read] = rowsOf<{
      hidden: number;
      repositories: Row[] | null;
      dependabot: DependabotReads;
    }>(
      await tx.execute(sql`
        WITH ${wanted}, took AS MATERIALIZED (
          SELECT ${sessions.id}, r.repository_id, ${sessions.createdAt},
            ${agentIdOfRelease(sessions.agentReleaseId)} AS agent_id,
            ${shownTo(db, viewer)} AS seen,
            q.id IS NOT NULL AND ${openToChannel(db, sql`q`)} AS told
          FROM ${sessions} CROSS JOIN LATERAL (${sessionRepositories}) r
          LEFT JOIN LATERAL (${parts.updatesRoutine(workspaceId, sql`r.repository_id`)}) q ON true
          WHERE ${sessions.ownerId} = ${workspaceId}
            AND ${repositoryId === undefined ? sql`true` : sql`r.repository_id = ${repositoryId}`}
            AND EXISTS (SELECT 1 FROM ${sessionPackageVersions} v
              WHERE v.session_id = ${sessions.id} OFFSET 0)
            AND NOT ${sessionCleanedUp(sessions.id)}
        ), shown AS MATERIALIZED (
          SELECT w.repository_id, w.registry, w.name, w.version,
            bool_or(${tookWanted(sql`took.seen AND took.told`)}) AS told
          FROM wanted w WHERE ${tookWanted(sql`took.seen`)}
          GROUP BY w.repository_id, w.registry, w.name, w.version
        ), alerts AS MATERIALIZED (
          SELECT d.* FROM ${repositoryDependabotAlerts} d
          WHERE d.workspace_id = ${workspaceId}::uuid
            AND ${repositoryId === undefined ? sql`true` : sql`d.repository_id = ${repositoryId}`}
            AND (d.repository_id IN (SELECT took.repository_id FROM took WHERE took.seen)
              OR (d.workspace_id, d.repository_id) IN (${agentRepositories}))
        ), of_sessions AS (
          SELECT l.repository_id,
            (array_agg(took.agent_id ORDER BY took.created_at DESC, took.id)
              FILTER (WHERE took.agent_id IS NOT NULL))[1] AS last_agent_id
          FROM took JOIN ${repositoryLockfiles} l
            ON l.repository_id = took.repository_id
            AND l.workspace_id = ${workspaceId}::uuid
            AND l.commit_sha IS NOT NULL
          WHERE took.seen
          GROUP BY l.repository_id
        ), listed AS (
          SELECT repository_id, o.last_agent_id, a.packages AS alerts,
            CASE WHEN a.state = 'failed' THEN a.read_at END AS alerts_from,
            (l.repository_id IS NULL OR ${judgedLockfiles})
              AND a.state IS DISTINCT FROM 'failed' AS judged,
            coalesce(${unreadLockfiles}, false) AS lockfiles_unread
          FROM of_sessions o
          FULL JOIN (SELECT * FROM alerts WHERE state IN ('read', 'failed')) a
            USING (repository_id)
          LEFT JOIN (SELECT repository_id, whole, commit_sha, tried_at, checked_sha256
              FROM ${repositoryLockfiles}
              WHERE workspace_id = ${workspaceId}::uuid) l
            USING (repository_id)
        )
        SELECT (SELECT count(DISTINCT took.id)::int FROM took
            WHERE NOT took.seen AND ${tookAnyWanted}) AS hidden,
          (SELECT jsonb_build_object(
              'notPermitted', count(*) FILTER (WHERE state = 'not_permitted'),
              'failed', count(*) FILTER (WHERE state = 'failed'),
              'unread', count(*) FILTER (WHERE state IS NULL),
              'reading', coalesce(bool_or(tried_at = 'epoch'
                OR (tried_at > now() - interval '2 minutes'
                  AND (answered_at IS NULL OR answered_at < tried_at))), false))
            FROM alerts) AS dependabot,
          (SELECT jsonb_agg(row) FROM (
            SELECT listed.repository_id, listed.judged,
              listed.lockfiles_unread, listed.last_agent_id,
              listed.alerts, listed.alerts_from,
              ${repositoryName} AS name,
              ${packagesOf(sql`p.workspace_id = ${workspaceId}::uuid
                AND p.repository_id = listed.repository_id
                AND (p.repository_id, p.registry, p.name, p.version) IN (
                  SELECT repository_id, registry, name, version FROM shown)`)} AS packages,
              ${workingAt(workspaceId, sql`listed.repository_id`)} AS under_way,
              (${updateSession(db, viewer, workspaceId, parts)}) AS session,
              (SELECT jsonb_build_object('routineId', q.id,
                  'agentId', q.agent_id, 'schedule', q.schedule,
                  'timeZone', q.time_zone, 'channelId', q.channel_id,
                  'on', q.state = 'on',
                  'includesAlerts', q.includes_dependabot_alerts, 'untold',
                  (SELECT coalesce(jsonb_agg(jsonb_build_array(
                      shown.registry, shown.name, shown.version)), '[]')
                    FROM shown WHERE NOT shown.told
                    AND shown.repository_id = listed.repository_id))
                FROM (${parts.updatesRoutine(workspaceId, sql`listed.repository_id`)}) q
              ) AS automatic
            FROM listed JOIN ${catalogRepositories} c ON c.id = listed.repository_id
            WHERE c.removed_at IS NULL) row) AS repositories`),
    );
    return {
      repositories: (read?.repositories ?? []).map((row) => ({
        repositoryId: row.repository_id,
        name: row.name,
        lastAgentId: row.last_agent_id,
        packages: row.packages ?? [],
        alerts: row.alerts,
        alertsFrom: row.alerts_from === null ? null : new Date(row.alerts_from),
        judged: row.judged,
        lockfilesUnread: row.lockfiles_unread,
        underWay: row.under_way,
        session: row.session && {
          sessionId: row.session.session_id,
          title: row.session.title,
          agentId: row.session.agent_id,
          status: row.session.status,
          checks: row.session.checks,
          pullRequest: row.session.pull_request,
        },
        automatic: row.automatic,
      })),
      hiddenSessionCount: read?.hidden ?? 0,
      dependabot: read?.dependabot ?? {
        notPermitted: 0,
        failed: 0,
        unread: 0,
        reading: false,
      },
    };
  });
}

/**
 * What the routine that updates the repository may be told: the versions taken
 * by the sessions everyone in its channel may open now, and what Dependabot
 * found. Neither while its agent does not have the repository on itself.
 */
export function readAutomaticUpdates(
  db: Database,
  workspaceId: string,
  repositoryId: string,
  parts: PackageSecurityParts,
): ReturnType<PackageSecurityStore["automaticUpdates"]> {
  return withoutJit(db, async (tx) => {
    const wanted = await wantedVersions(tx, workspaceId, repositoryId);
    const [row] = rowsOf<{
      name: string;
      packages: VulnerablePackage[] | null;
      alerts: DependabotPackage[] | null;
      stale: boolean;
      includes_alerts: boolean;
      agent_has_it: boolean;
      unread: boolean;
    }>(
      await tx.execute(sql`
        WITH ${wanted}, told AS MATERIALIZED (
          SELECT ${sessions.id}
          FROM (${parts.updatesRoutine(workspaceId, sql`${repositoryId}`)}) q
          JOIN ${sessions} ON ${sessions.ownerId} = ${workspaceId}
          WHERE EXISTS (SELECT 1 FROM (${sessionRepositories}) r
              WHERE r.repository_id = ${repositoryId})
            AND NOT ${sessionCleanedUp(sessions.id)}
            AND ${openToChannel(db, sql`q`)}
        ), taken AS MATERIALIZED (
          SELECT DISTINCT w.registry, w.name, w.version
          FROM wanted w ${takers} JOIN told ON told.id = v.session_id
        )
        SELECT ${repositoryName} AS name, d.packages AS alerts,
          d.state IS NOT DISTINCT FROM 'failed' AS stale,
          q.includes_dependabot_alerts AS includes_alerts,
          (q.workspace_id, q.agent_id, c.id) IN (${repositoriesOfAgents}) AS agent_has_it,
          EXISTS (SELECT 1 FROM ${repositoryLockfiles} l
            WHERE l.workspace_id = ${workspaceId}::uuid
              AND l.repository_id = c.id AND NOT ${judgedLockfiles})
            OR (q.includes_dependabot_alerts
              AND coalesce(d.state, '') NOT IN ('read', 'off')) AS unread,
          ${packagesOf(sql`p.workspace_id = ${workspaceId}::uuid
            AND p.repository_id = c.id
            AND (p.registry, p.name, p.version) IN (
              SELECT registry, name, version FROM taken)`)} AS packages
        FROM ${catalogRepositories} c
        CROSS JOIN LATERAL (${parts.updatesRoutine(workspaceId, sql`c.id`)}) q
        LEFT JOIN ${repositoryDependabotAlerts} d ON d.repository_id = c.id
          AND d.workspace_id = ${workspaceId}::uuid
        WHERE c.id = ${repositoryId} AND c.removed_at IS NULL`),
    );
    if (row === undefined) return null;
    if (!row.agent_has_it) {
      const { name, stale, includes_alerts: includesAlerts } = row;
      const nothing = { packages: [], alerts: [], unread: true };
      return { name, stale, includesAlerts, ...nothing };
    }
    return {
      name: row.name,
      packages: row.packages ?? [],
      alerts: row.alerts ?? [],
      stale: row.stale,
      includesAlerts: row.includes_alerts,
      unread: row.unread,
    };
  });
}

/** Whether any session, seen or not, works at the repository's updates now. */
const workingAt = (workspaceId: string, repositoryId: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM ${packageUpdateSessions} w JOIN ${sessions} s ON s.id = w.session_id
  WHERE w.repository_id = ${repositoryId} AND s.owner_id = ${workspaceId}
    AND s.status IN ('queued', 'running'))`;

export async function updateUnderWay(
  db: Database,
  workspaceId: string,
  repositoryId: string,
): ReturnType<PackageSecurityStore["updateUnderWay"]> {
  const [row] = rowsOf<{
    session_id: string;
    pull_request: { number: number; url: string } | null;
  }>(
    await db.execute(sql`
      SELECT u.session_id, ${pullRequestOf} AS pull_request
      FROM ${packageUpdateSessions} u
      JOIN ${sessions} ON ${sessions.id} = u.session_id
      LEFT JOIN LATERAL (${openPullRequest()}) o ON true
      WHERE u.repository_id = ${repositoryId}
        AND ${sessions.ownerId} = ${workspaceId}
        AND (o.url IS NOT NULL OR ${sessions.status} IN ('queued', 'running'))
      ORDER BY (o.url IS NOT NULL) DESC, u.started_at DESC, u.session_id
      LIMIT 1`),
  );
  return row === undefined
    ? null
    : {
        by: row.pull_request === null ? "session" : "pull_request",
        sessionId: row.session_id,
        pullRequest: row.pull_request,
      };
}

/** The pull request `o` of `openPullRequest`, where there is one. */
const pullRequestOf = sql`CASE WHEN o.url IS NOT NULL THEN
  jsonb_build_object('number', o.external_id::bigint, 'url', o.url) END`;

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
 * Holds the repository for one person's start: false while another's holds it.
 * One never let go, its server gone, is over after two minutes.
 */
export async function claimUpdate(
  db: Database,
  workspaceId: string,
  repositoryId: string,
): Promise<boolean> {
  const claimed = rowsOf(
    await db.execute(sql`
      INSERT INTO ${repositoryLockfiles} AS l
        (workspace_id, repository_id, tried_at, update_claimed_at)
      SELECT listed.workspace_id, listed.repository_id, 'epoch'::timestamptz, now()
      FROM (
        SELECT workspace_id, repository_id FROM ${repositoryLockfiles}
        UNION SELECT workspace_id, repository_id FROM ${repositoryDependabotAlerts}
      ) listed
      WHERE listed.workspace_id = ${workspaceId}::uuid
        AND listed.repository_id = ${repositoryId}
      ON CONFLICT (workspace_id, repository_id) DO UPDATE
        SET update_claimed_at = now()
        WHERE l.update_claimed_at IS NULL
          OR l.update_claimed_at < now() - interval '2 minutes'
      RETURNING l.repository_id`),
  );
  return claimed.length > 0;
}

export async function releaseUpdate(
  db: Database,
  workspaceId: string,
  repositoryId: string,
): Promise<void> {
  await db.execute(sql`
    UPDATE ${repositoryLockfiles} AS l SET update_claimed_at = NULL
    WHERE l.workspace_id = ${workspaceId}::uuid
      AND l.repository_id = ${repositoryId}`);
}

/**
 * The session to show for the updates of `listed`: of those the viewer sees,
 * the latest with an open pull request, or at work, or else the latest.
 */
const updateSession = (
  db: Database,
  viewer: SessionViewer,
  workspaceId: string,
  { servedTitle }: PackageSecurityParts,
): SQL => sql`
  SELECT jsonb_build_object('session_id', ${sessions.id},
    'title', ${servedTitle("sessions", { db, viewer })},
    'agent_id', ${agentIdOfRelease(sessions.agentReleaseId)},
    'status', ${sessions.status}, 'checks', u.checks,
    'pull_request', ${pullRequestOf})
  FROM ${packageUpdateSessions} u
  JOIN ${sessions} ON ${sessions.id} = u.session_id
  LEFT JOIN LATERAL (${openPullRequest()}) o ON true
  WHERE u.repository_id = listed.repository_id
    AND ${sessions.ownerId} = ${workspaceId} AND ${shownTo(db, viewer)}
  ORDER BY (o.url IS NOT NULL) DESC,
    (${sessions.status} IN ('queued', 'running', 'needs_input')) DESC,
    u.started_at DESC, u.session_id LIMIT 1`;
