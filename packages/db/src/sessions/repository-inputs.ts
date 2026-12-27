import type { WerftConfigReadOutcome } from "@werft-ai/contracts";
import {
  attachedConfigKeys,
  type CatalogRepositoryView,
  parseStoredWerftConfig,
  type RepositoryLaunchInput,
  type WerftConfigKey,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { createPostgresGitHubGateStore } from "../github/index.ts";
import type { Database } from "../queries.ts";
import {
  sessionRepositoryAttachments as attachments,
  catalogRepositories as catalog,
  repositoryConfigs as configs,
  sessions,
  unassignedSessions,
} from "../schema.ts";
import { wakeScheduler } from "./scheduler-wake.ts";

export const CONFIG_WAIT_MS = 5000;

/** A cheap prefilter only. The current grant decides which keys may be read. */
export const mayHaveRepositories = sql<boolean>`(
  ${sessions.repositoryId} IS NOT NULL OR coalesce(cardinality(${sessions.attachedRepositoryIds}), 0) > 0
  OR EXISTS (SELECT 1 FROM ${attachments} WHERE ${attachments.sessionId} = ${sessions.id}
    AND ${attachments.status} = 'attached')
)`;

export async function sessionConfigKeys(
  db: Database,
  sessionId: string,
): Promise<WerftConfigKey[]> {
  const context = await createPostgresGitHubGateStore(db).context(sessionId);
  if (!context?.agent?.githubEnabled) return [];
  const rows = await db
    .select({
      repositoryId: attachments.repositoryId,
      status: attachments.status,
    })
    .from(attachments)
    .where(eq(attachments.sessionId, sessionId))
    .orderBy(asc(attachments.requestedAt), asc(attachments.repositoryId));
  const ids = [
    ...(context.attachedRepositoryIds ?? []),
    ...rows.map((row) => row.repositoryId),
  ];
  if (context.repositoryId) ids.push(context.repositoryId);
  if (!ids.length) return [];
  const entries = await db
    .select({
      id: catalog.id,
      url: catalog.url,
      branch: catalog.branch,
      authKind: catalog.authKind,
    })
    .from(catalog)
    .where(and(inArray(catalog.id, ids), isNull(catalog.removedAt)));
  const repositories: Record<string, CatalogRepositoryView> =
    Object.create(null);
  for (const { id, url, branch, authKind } of entries) {
    repositories[id] = {
      url,
      branch,
      ...(authKind === "github_app" ? { github_app: true } : {}),
      ...(authKind === "github_app_explicit" ? { own_github_app: true } : {}),
    };
  }
  return attachedConfigKeys(
    { repositories },
    context,
    rows.map((row) => ({
      repositoryId: row.repositoryId,
      status: row.status === "attached" ? "attached" : "pending",
    })),
  );
}

export async function sessionRepositoryInputs(
  db: Database,
  sessionId: string,
  signaledAt: Date,
) {
  const keys = await sessionConfigKeys(db, sessionId);
  const repositories: RepositoryLaunchInput[] = [];
  const due: WerftConfigKey[] = [];
  if (!keys.length) return { repositories, due };
  const rows = await db
    .select()
    .from(configs)
    .where(
      or(
        ...keys.map((key) =>
          and(
            eq(configs.workspaceId, key.workspaceId),
            eq(configs.repositoryId, key.repositoryId),
            eq(configs.branch, key.branch),
          ),
        ),
      ),
    );
  const byId = new Map(rows.map((row) => [row.repositoryId, row]));
  for (const key of keys) {
    const row = byId.get(key.repositoryId);
    const stale = !row || row.checkedAt < signaledAt;
    if (stale) due.push(key);
    const config = parseStoredWerftConfig(row?.goodConfig);
    repositories.push({
      repositoryId: key.repositoryId,
      branch: key.branch,
      goodAt: row?.goodAt?.toISOString() ?? null,
      outcome: stale ? "unreachable" : (row.outcome as WerftConfigReadOutcome),
      good:
        config && row?.goodCommit ? { commit: row.goodCommit, config } : null,
    });
  }
  return { repositories, due };
}

/** Only fresh signals can still be waiting. A stopped API never blocks planning. */
export async function pendingConfigReads(db: Database, limit: number) {
  const rows = await db
    .select({
      sessionId: sessions.id,
      signaledAt: unassignedSessions.signaledAt,
    })
    .from(unassignedSessions)
    .innerJoin(sessions, eq(sessions.id, unassignedSessions.sessionId))
    .where(
      and(
        sql`${unassignedSessions.signaledAt} > now() - ${CONFIG_WAIT_MS} * interval '1 millisecond'`,
        mayHaveRepositories,
      ),
    )
    .orderBy(asc(unassignedSessions.signaledAt))
    .limit(limit);
  const pending = new Map<
    string,
    { key: WerftConfigKey; signaledAt: Date; sessionIds: string[] }
  >();
  for (const { sessionId, signaledAt } of rows) {
    const { due } = await sessionRepositoryInputs(db, sessionId, signaledAt);
    for (const key of due) {
      // A shared read can be the first use by several different agents.
      const id = JSON.stringify(key);
      const sessionIds = pending.get(id)?.sessionIds ?? [];
      sessionIds.push(sessionId);
      pending.set(id, { key, signaledAt, sessionIds });
    }
  }
  return [...pending.values()];
}

/**
 * The lock, then the freshness check, exclude another API and a just-finished
 * read. `read` answers whether it checked the repository. If it did, the
 * scheduler is woken: the pass that the session's own signal started has
 * already passed it over for want of this read.
 */
export async function claimConfigRead(
  db: Database,
  key: WerftConfigKey,
  signaledAt: Date,
  read: (tx: Database) => Promise<boolean>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [held] = await tx
      .select({
        acquired: sql<boolean>`pg_try_advisory_xact_lock(hashtextextended(${JSON.stringify(key)},0))`,
      })
      .from(catalog)
      .where(
        and(
          eq(catalog.id, key.repositoryId),
          eq(catalog.branch, key.branch),
          isNull(catalog.removedAt),
        ),
      );
    if (!held?.acquired) return false;
    const [row] = await tx
      .select({ checkedAt: configs.checkedAt })
      .from(configs)
      .where(
        and(
          eq(configs.workspaceId, key.workspaceId),
          eq(configs.repositoryId, key.repositoryId),
          eq(configs.branch, key.branch),
        ),
      );
    if (row && row.checkedAt >= signaledAt) return false;
    const checked = await read(tx);
    if (checked) await wakeScheduler(tx, "queued");
    return checked;
  });
}
