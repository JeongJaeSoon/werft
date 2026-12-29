import { and, asc, eq, inArray } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import {
  skillGitSources,
  skillRepositories,
  skillRepositorySkills,
} from "../../schema.ts";

/**
 * `picked` without the repository skills a new session no longer takes: it was
 * resolved before the session's transaction. Each skill's repository row and
 * directory row are read held shared, so a switch off or a removal that has
 * committed is read here, and a later one waits for the session. A name of no
 * repository stays.
 */
export async function skillsStillOn<
  Extension extends { name: string },
  Plugin extends { name: string },
>(
  tx: Database,
  workspaceId: string | null | undefined,
  picked: {
    extensions?: readonly Extension[];
    extensionPlugins?: readonly Plugin[];
  },
): Promise<{
  extensions: Extension[] | undefined;
  extensionPlugins: Plugin[] | undefined;
}> {
  const off = await switchedOff(
    tx,
    workspaceId,
    picked.extensions?.map((extension) => extension.name) ?? [],
  );
  const on = <T extends { name: string }>(all: readonly T[] | undefined) =>
    all?.filter((one) => !off.has(one.name));
  return {
    extensions: on(picked.extensions),
    extensionPlugins: on(picked.extensionPlugins),
  };
}

async function switchedOff(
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
