import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";

/**
 * Of `names`, the repository skills a new session no longer takes, read with
 * each one's repository row and directory row held shared: a switch off or a
 * removal that committed since the names were resolved is read here, and a
 * later one waits for the session. A name of no repository is not answered.
 */
export async function skillsSwitchedOff(
  tx: Database,
  workspaceId: string | null | undefined,
  names: readonly string[],
): Promise<Set<string>> {
  if (!workspaceId || names.length === 0) return new Set();
  const rows = await tx
    .select({
      name: skillGitSources.name,
      removedAt: skillRepositories.removedAt,
      enabled: skillRepositorySkills.enabled,
    })
    .from(skillGitSources)
    .innerJoin(
      skillRepositories,
      and(
        eq(skillRepositories.id, skillGitSources.repositorySourceId),
        eq(skillRepositories.workspaceId, skillGitSources.workspaceId),
      ),
    )
    .innerJoin(
      skillRepositorySkills,
      and(
        eq(skillRepositorySkills.skillRepositoryId, skillRepositories.id),
        eq(skillRepositorySkills.path, skillGitSources.path),
      ),
    )
    .where(
      and(
        eq(skillGitSources.workspaceId, workspaceId),
        inArray(skillGitSources.name, [...names]),
      ),
    )
    // Repository before directory, as every writer of the two takes them.
    .orderBy(asc(skillRepositories.id), asc(skillRepositorySkills.id))
    .for("share", { of: [skillRepositories, skillRepositorySkills] });
  return new Set(
    rows
      .filter((row) => row.removedAt !== null || !row.enabled)
      .map((row) => row.name),
  );
}
