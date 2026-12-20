import type {
  RepositoryConfigRecord,
  WerftConfigKey,
  WerftConfigMemory,
} from "@werft-ai/platform";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { repositoryConfigs } from "../schema.ts";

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
      await db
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
    },
  };
}
