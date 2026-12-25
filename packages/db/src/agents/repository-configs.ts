import {
  newSessionGitHubPolicy,
  type RepositoryConfigStatus,
  type WerftConfigReadOutcome,
} from "@werft-ai/contracts";
import type {
  RepositoryConfigRecord,
  WerftConfigKey,
  WerftConfigMemory,
} from "@werft-ai/platform";
import { parseStoredWerftConfig, unusableEnvNames } from "@werft-ai/platform";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { agentGitHubSettingsOf } from "../github/index.ts";
import type { Database } from "../queries.ts";
import { catalogRepositories, repositoryConfigs } from "../schema.ts";

/** What was read of a repository, gone with its registration. */
export async function deleteRepositoryConfigs(
  tx: Database,
  repositoryId: string,
): Promise<void> {
  await tx
    .delete(repositoryConfigs)
    .where(eq(repositoryConfigs.repositoryId, repositoryId));
}

/** Use the same scope as the GitHub tab, without asking GitHub about installations. */
export async function agentRepositoryConfigs(
  db: Database,
  workspaceId: string,
  agentId: string,
  releasePin: unknown,
): Promise<RepositoryConfigStatus[]> {
  const { settings } = newSessionGitHubPolicy(
    await agentGitHubSettingsOf(db, agentId),
    releasePin,
  );
  if (!settings || settings === "invalid" || !settings.repositories.length)
    return [];
  const rows = await db
    .select({
      owner: catalogRepositories.owner,
      name: catalogRepositories.name,
      config: repositoryConfigs,
    })
    .from(catalogRepositories)
    .leftJoin(
      repositoryConfigs,
      and(
        eq(repositoryConfigs.workspaceId, workspaceId),
        eq(repositoryConfigs.repositoryId, catalogRepositories.id),
        eq(repositoryConfigs.branch, catalogRepositories.branch),
      ),
    )
    .where(
      and(
        isNull(catalogRepositories.removedAt),
        inArray(catalogRepositories.id, settings.repositories),
      ),
    )
    .orderBy(catalogRepositories.owner, catalogRepositories.name);
  return rows.map(({ owner, name, config }) => {
    const good = config && parseStoredWerftConfig(config.goodConfig);
    return {
      repository: `${owner}/${name}`,
      read: config && {
        outcome: config.outcome as WerftConfigReadOutcome,
        checked_at: config.checkedAt.toISOString(),
        commit: config.headCommit?.slice(0, 7) ?? null,
        line: config.line,
        wrong_name: config.reason === "wrong_name",
        docker: good?.docker ?? null,
        unusable_names: good ? unusableEnvNames(good.env) : [],
      },
    };
  });
}

/** The memory of what each repository branch's config came to, one row per branch. */
export function createPostgresWerftConfigMemory(
  db: Database,
): WerftConfigMemory {
  return {
    async read(key) {
      const [row] = await db
        .select()
        .from(repositoryConfigs)
        .where(
          and(
            eq(repositoryConfigs.workspaceId, key.workspaceId),
            eq(repositoryConfigs.repositoryId, key.repositoryId),
            eq(repositoryConfigs.branch, key.branch),
          ),
        );
      if (row === undefined) return null;
      return {
        checkedAt: row.checkedAt,
        outcome: row.outcome as RepositoryConfigRecord["outcome"],
        reason: row.reason,
        line: row.line,
        headCommit: row.headCommit,
        good:
          row.goodCommit === null || row.goodAt === null
            ? null
            : {
                commit: row.goodCommit,
                config: row.goodConfig,
                at: row.goodAt,
              },
      };
    },

    async record(key: WerftConfigKey, result) {
      const read = {
        checkedAt: result.startedAt,
        outcome: result.outcome,
        reason: result.reason,
        line: result.line,
      };
      const head =
        result.headCommit === null ? {} : { headCommit: result.headCommit };
      const change = result.good;
      const good =
        change.kind === "keep"
          ? {}
          : change.kind === "clear"
            ? { goodCommit: null, goodConfig: null, goodAt: null }
            : {
                goodCommit: change.commit,
                goodConfig: change.config,
                goodAt: change.at,
              };
      await db.transaction(async (tx) => {
        // Serialize with catalog removal so a late read cannot recreate a deleted entry.
        const [active] = await tx
          .select({ id: catalogRepositories.id })
          .from(catalogRepositories)
          .where(
            and(
              eq(catalogRepositories.id, key.repositoryId),
              isNull(catalogRepositories.removedAt),
            ),
          )
          .for("share");
        if (!active) return;
        await tx
          .insert(repositoryConfigs)
          .values({
            ...key,
            ...read,
            ...head,
            ...(change.kind === "set" ? good : {}),
          })
          .onConflictDoUpdate({
            target: [
              repositoryConfigs.workspaceId,
              repositoryConfigs.repositoryId,
              repositoryConfigs.branch,
            ],
            set: { ...read, ...head, ...good },
            // A read that started earlier does not overwrite a later one.
            setWhere: lt(repositoryConfigs.checkedAt, sql`excluded.checked_at`),
          });
      });
    },
  };
}
