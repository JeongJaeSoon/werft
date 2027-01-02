import type { GitHubRepositoryId } from "@werft-ai/contracts";
import { type BundleManifest, extensionSourceOf } from "@werft-ai/platform";
import { inArray } from "drizzle-orm";
import type { Database } from "../../queries.ts";
import { extensionBundles } from "../../schema.ts";
import { gitVersionOf } from "../skills/skill-git-sources.ts";

/**
 * What the engine's plugin name is worked out from, for versions a session
 * pinned: each one's manifest plugin name and the repository it was read
 * from. A version row is never deleted, and neither column is ever updated.
 */
export async function pinnedPluginSourcesOf(
  tx: Database,
  ids: readonly string[],
): Promise<Map<string, { slug: string; source: GitHubRepositoryId | null }>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      id: extensionBundles.id,
      manifest: extensionBundles.manifest,
      git: extensionBundles.git,
    })
    .from(extensionBundles)
    .where(inArray(extensionBundles.id, [...ids]));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        slug: (row.manifest as BundleManifest).slug,
        source: extensionSourceOf(gitVersionOf(row.git)),
      },
    ]),
  );
}
