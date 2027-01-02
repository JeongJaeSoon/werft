import { randomUUID } from "node:crypto";
import {
  type PackageFindingsStore,
  type RepositoryLockedVersion,
  rolesHolding,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  catalogRepositories,
  memberships,
  sessionOutcomes,
  sessions,
  workspaces,
} from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  claimDependabotReads,
  releaseDependabotRead,
  saveDependabotAlerts,
} from "./dependabot-reads.ts";
import { sessionRepositories } from "./package-sessions.ts";
import {
  packageAdvisoryList,
  packageAlerts,
  packageAllowances,
  packageUpdateSessions,
  packageVersions,
  repositoryLockfiles,
  repositoryVulnerablePackages,
  sessionPackageNotices,
  sessionPackageVersions,
} from "./schema.ts";

type LockfileRow = {
  workspace_id: string;
  repository_id: string;
  commit_sha: string | null;
};

const keyOf = (row: LockfileRow) => ({
  workspaceId: row.workspace_id,
  repositoryId: row.repository_id,
});

// A statement takes only so many values, and a lockfile holds any number.
const ROWS_AT_ONCE = 1_000;
function* inParts<T>(rows: readonly T[]): Generator<readonly T[]> {
  for (let at = 0; at < rows.length; at += ROWS_AT_ONCE) {
    yield rows.slice(at, at + ROWS_AT_ONCE);
  }
}

// How often the default branch is looked at anew: hourly, soon after a pull
// request that updates it was merged.
const lockfilesDue = sql`(l.tried_at <= now() - interval '1 hour'
  OR (l.tried_at <= now() - interval '1 minute' AND EXISTS (
    SELECT 1 FROM ${packageUpdateSessions} u
    JOIN ${sessionOutcomes} o ON o.session_id = u.session_id
      AND o.repository_id = u.repository_id
    WHERE u.repository_id = l.repository_id AND o.state = 'merged'
      AND o.merged_at > coalesce(l.read_at, '-infinity'))))`;

/** Sends a person one message of an alert, in the transaction that raises it. */
export type TellOfPackageAlert = (
  tx: Database,
  notice: {
    workspaceId: string;
    userId: string;
    sourceKey: string;
    kind: "malicious_package_found" | "malicious_package_taken";
    facts: { name: string; version: string };
  },
) => Promise<unknown>;

export const createPackageFindingsStoreWith = (
  db: Database,
  tell: TellOfPackageAlert,
): PackageFindingsStore => ({
  async trackRepositories(sessionId) {
    const which =
      sessionId === undefined
        ? sql`EXISTS (SELECT 1 FROM ${sessionPackageVersions} v
            WHERE v.session_id = ${sessions.id} OFFSET 0)`
        : eq(sessions.id, sessionId);
    // One looked at in the last minutes is not due again for every report.
    await db.execute(sql`
      INSERT INTO ${repositoryLockfiles} AS l
        (workspace_id, repository_id, tried_at)
      SELECT DISTINCT ${workspaces.id}, r.repository_id, 'epoch'::timestamptz
      FROM ${sessions}
      JOIN ${workspaces} ON ${workspaces.id}::text = ${sessions.ownerId}
      CROSS JOIN LATERAL (${sessionRepositories}) r
      JOIN ${catalogRepositories} ON ${catalogRepositories.id} = r.repository_id
        AND ${catalogRepositories.removedAt} IS NULL
      WHERE ${which}
      ORDER BY 1, 2
      ON CONFLICT (workspace_id, repository_id) DO UPDATE SET tried_at = 'epoch'
        WHERE l.tried_at <= now() - interval '10 minutes'`);
  },

  async claimLockfileReads(limit, sessionId) {
    const due =
      sessionId === undefined
        ? lockfilesDue
        : sql`l.commit_sha IS NULL AND EXISTS (SELECT 1 FROM ${sessions}
            CROSS JOIN LATERAL (${sessionRepositories}) r
            WHERE ${sessions.id} = ${sessionId}
              AND ${sessions.ownerId} = l.workspace_id::text
              AND r.repository_id = l.repository_id)`;
    const rows = rowsOf<LockfileRow>(
      await db.execute(sql`
        UPDATE ${repositoryLockfiles} AS l SET tried_at = now()
        FROM (
          SELECT l.workspace_id, l.repository_id FROM ${repositoryLockfiles} l
          JOIN ${catalogRepositories} ON ${catalogRepositories.id} = l.repository_id
            AND ${catalogRepositories.removedAt} IS NULL
          WHERE ${due}
          ORDER BY l.tried_at LIMIT ${limit}
          FOR UPDATE OF l SKIP LOCKED
        ) due
        WHERE l.workspace_id = due.workspace_id
          AND l.repository_id = due.repository_id
        RETURNING l.workspace_id, l.repository_id, l.commit_sha`),
    );
    return rows.map((row) => ({ ...keyOf(row), commitSha: row.commit_sha }));
  },

  async saveLockfiles({ workspaceId, repositoryId }, read) {
    await db
      .update(repositoryLockfiles)
      .set({ ...read, readAt: DB_NOW, checkedSha256: null })
      .where(
        and(
          eq(repositoryLockfiles.workspaceId, workspaceId),
          eq(repositoryLockfiles.repositoryId, repositoryId),
        ),
      );
  },

  async uncheckedRepositories(sha256, limit, after) {
    const rows = rowsOf<
      LockfileRow & { commit_sha: string; versions: RepositoryLockedVersion[] }
    >(
      await db.execute(sql`
        SELECT workspace_id, repository_id, commit_sha, versions
        FROM ${repositoryLockfiles}
        WHERE commit_sha IS NOT NULL
          AND checked_sha256 IS DISTINCT FROM ${sha256}
          AND ${
            after === null
              ? sql`true`
              : sql`(workspace_id, repository_id) > (${after.workspaceId}::uuid, ${after.repositoryId})`
          }
        ORDER BY workspace_id, repository_id LIMIT ${limit}`),
    );
    return rows.map((row) => ({
      ...keyOf(row),
      commitSha: row.commit_sha,
      versions: row.versions,
    }));
  },

  async saveVulnerable(
    { workspaceId, repositoryId, commitSha },
    checkedSha256,
    packages,
  ) {
    await db.transaction(async (tx) => {
      const [held] = await tx
        .update(repositoryLockfiles)
        .set({ checkedSha256 })
        .where(
          and(
            eq(repositoryLockfiles.workspaceId, workspaceId),
            eq(repositoryLockfiles.repositoryId, repositoryId),
            eq(repositoryLockfiles.commitSha, commitSha),
          ),
        )
        .returning({ id: repositoryLockfiles.repositoryId });
      if (held === undefined) return;
      await tx
        .delete(repositoryVulnerablePackages)
        .where(
          and(
            eq(repositoryVulnerablePackages.workspaceId, workspaceId),
            eq(repositoryVulnerablePackages.repositoryId, repositoryId),
          ),
        );
      for (const some of inParts(packages)) {
        await tx
          .insert(repositoryVulnerablePackages)
          .values(some.map((one) => ({ workspaceId, repositoryId, ...one })));
      }
    });
  },

  async forgetChecked({ workspaceId, repositoryId, commitSha }) {
    await db
      .update(repositoryLockfiles)
      .set({ checkedSha256: null })
      .where(
        and(
          eq(repositoryLockfiles.workspaceId, workspaceId),
          eq(repositoryLockfiles.repositoryId, repositoryId),
          eq(repositoryLockfiles.commitSha, commitSha),
        ),
      );
  },

  claimDependabotReads: (limit) => claimDependabotReads(db, limit),
  releaseDependabotRead: (key) => releaseDependabotRead(db, key),
  saveDependabotAlerts: (...answer) => saveDependabotAlerts(db, ...answer),

  async claimChecksReads(limit) {
    const rows = rowsOf<{
      session_id: string;
      workspace_id: string;
      repository_id: string;
      pull_request: string;
    }>(
      await db.execute(sql`
        UPDATE ${packageUpdateSessions} AS u SET checks_at = now()
        FROM (
          SELECT u.session_id, ${sessions.ownerId} AS workspace_id,
            o.external_id AS pull_request
          FROM ${packageUpdateSessions} u
          JOIN ${sessions} ON ${sessions.id} = u.session_id
          CROSS JOIN LATERAL (${openPullRequest()}) o
          WHERE coalesce(u.checks_at, '-infinity') <= now() - interval '2 minutes'
          ORDER BY u.checks_at NULLS FIRST LIMIT ${limit}
          FOR UPDATE OF u SKIP LOCKED
        ) due
        WHERE u.session_id = due.session_id
        RETURNING u.session_id, due.workspace_id, u.repository_id,
          due.pull_request`),
    );
    return rows.map((row) => ({
      sessionId: row.session_id,
      workspaceId: row.workspace_id,
      repositoryId: row.repository_id,
      pullRequest: Number(row.pull_request),
    }));
  },

  async saveChecks(sessionId, checks) {
    await db
      .update(packageUpdateSessions)
      .set({ checks })
      .where(eq(packageUpdateSessions.sessionId, sessionId));
  },

  async installsChecked(sha256) {
    const [row] = await db
      .select({ sha256: packageAdvisoryList.checkedSha256 })
      .from(packageAdvisoryList)
      .limit(1);
    return row?.sha256 === sha256;
  },

  async markInstallsChecked(checkedSha256) {
    await db.update(packageAdvisoryList).set({ checkedSha256 });
  },

  async versionsTaken(after, limit) {
    const { registry, name, version } = packageVersions;
    return db
      .select({ registry, name, version })
      .from(packageVersions)
      .where(
        after === null
          ? undefined
          : sql`(${registry}, ${name}, ${version}) > (${after.registry}, ${after.name}, ${after.version})`,
      )
      .orderBy(registry, name, version)
      .limit(limit);
  },

  async raiseAlerts(versions) {
    for (const version of versions) {
      await db.transaction((tx) => raiseAlert(tx, version, tell));
    }
  },

  async lockedOfSession(sessionId) {
    const rows = rowsOf<{
      commit_sha: string | null;
      versions: RepositoryLockedVersion[];
    }>(
      await db.execute(sql`
        SELECT l.commit_sha, l.versions
        FROM ${sessions} CROSS JOIN LATERAL (${sessionRepositories}) r
        LEFT JOIN ${repositoryLockfiles} l ON l.repository_id = r.repository_id
          AND l.workspace_id::text = ${sessions.ownerId}
        WHERE ${sessions.id} = ${sessionId}`),
    );
    return rows.some((row) => row.commit_sha === null)
      ? null
      : rows.flatMap((row) => row.versions);
  },

  async addNotices(sessionId, packages) {
    for (const some of inParts(packages)) {
      await db
        .insert(sessionPackageNotices)
        .values(
          some.map(
            ({ registry, name, version, severity, fixed, advisories }) => ({
              sessionId,
              registry,
              name,
              version,
              severity,
              fixed,
              advisoryId: advisories[0]?.id ?? "",
            }),
          ),
        )
        .onConflictDoNothing();
    }
  },
});

/**
 * The open pull request the session of `u` made in its repository, the latest
 * of several that are `which`.
 */
export const openPullRequest = (which: SQL = sql`true`): SQL => sql`
  SELECT o.external_id, o.url, o.metadata, o.created_at FROM ${sessionOutcomes} o
  WHERE o.session_id = u.session_id AND o.repository_id = u.repository_id
    AND o.type = 'github_pull_request' AND o.state = 'open'
    AND o.external_id ~ '^[0-9]{1,15}$' AND ${which}
  ORDER BY o.created_at DESC, o.id LIMIT 1`;

/** Alerts each workspace once of a version its sessions took unawares. */
async function raiseAlert(
  tx: Database,
  of: {
    registry: string;
    name: string;
    version: string;
    advisoryId: string;
  },
  tell: TellOfPackageAlert,
): Promise<void> {
  // The sessions that took it while no owner let it in.
  const took = sql`
    FROM ${sessionPackageVersions} v
    JOIN ${sessions} ON ${sessions.id} = v.session_id
    WHERE v.registry = ${of.registry} AND v.name = ${of.name}
      AND v.version = ${of.version}
      AND NOT EXISTS (
        SELECT 1 FROM ${packageAllowances} pa
        WHERE pa.workspace_id::text = ${sessions.ownerId}
          AND pa.registry = v.registry AND pa.name = v.name
          AND pa.version IN (v.version, '*') AND pa.reason = 'known_malware'
          AND v.installed_at BETWEEN pa.allowed_at
            AND coalesce(pa.ended_at, pa.until))`;
  const hurt = rowsOf<{ workspace_id: string; installed_at: Date | string }>(
    await tx.execute(sql`
      SELECT ${workspaces.id} AS workspace_id, t.installed_at
      FROM (SELECT ${sessions.ownerId} AS owner_id,
          max(v.installed_at) AS installed_at ${took}
        GROUP BY ${sessions.ownerId}) t
      JOIN ${workspaces} ON ${workspaces.id}::text = t.owner_id`),
  );
  for (const { workspace_id: workspaceId, installed_at } of hurt) {
    const [alert] = await tx
      .insert(packageAlerts)
      .values({
        id: randomUUID(),
        workspaceId,
        ...of,
        installedAt: new Date(installed_at),
      })
      .onConflictDoNothing()
      .returning({ id: packageAlerts.id });
    if (alert === undefined) continue;
    const told = rowsOf<{ user_id: string; owner: boolean }>(
      await tx.execute(sql`
        SELECT m.user_id, m.owner FROM (
          SELECT ${memberships.userId} AS user_id,
            ${memberships.role} IN (${sqlLiterals(rolesHolding("workspace.manage"))}) AS owner
          FROM ${memberships}
          WHERE ${memberships.workspaceId} = ${workspaceId}
            AND ${memberships.disabledAt} IS NULL
        ) m
        WHERE m.owner OR m.user_id IN (
          SELECT ${sessions.createdByUserId} ${took}
            AND ${sessions.ownerId} = ${workspaceId})
        ORDER BY m.user_id`),
    );
    for (const { user_id: userId, owner } of told) {
      await tell(tx, {
        workspaceId,
        userId,
        sourceKey: `package_alert:${alert.id}`,
        kind: owner ? "malicious_package_found" : "malicious_package_taken",
        facts: { name: of.name, version: of.version },
      });
    }
  }
}
