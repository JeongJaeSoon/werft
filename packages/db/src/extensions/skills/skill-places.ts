import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { catalogRepositories, extensionBundles } from "../../schema.ts";

/**
 * The folders these versions were read from, of the repositories the catalog
 * holds too. A repository is matched by GitHub's id, so one renamed since
 * still is the same; a catalog row with no such id matches nothing.
 */
export async function skillPlacesOf(
  tx: Database,
  bundleIds: readonly string[],
): Promise<{ repositoryId: string; path: string }[]> {
  if (bundleIds.length === 0) return [];
  return await tx
    .selectDistinct({
      repositoryId: catalogRepositories.id,
      path: sql<string>`${extensionBundles.git} ->> 'path'`,
    })
    .from(extensionBundles)
    .innerJoin(
      catalogRepositories,
      eq(
        sql`${catalogRepositories.githubRepositoryId}::text`,
        sql`${extensionBundles.git} ->> 'repository_id'`,
      ),
    )
    .where(
      and(
        inArray(extensionBundles.id, [...bundleIds]),
        sql`${extensionBundles.git} ->> 'path' IS NOT NULL`,
      ),
    );
}
