import type { PackageSecurityStore } from "./ports/package-security-store.ts";
import { updatesBlock } from "./repository-updates.ts";

/** What a routine's run that updates a repository is told; null for nothing to do. */
export type PackageUpdates = (routine: {
  workspaceId: string;
  updatesRepositoryId: string;
}) => Promise<string | null>;

/**
 * Reads the updates as everyone in the routine's channel may see them now,
 * whoever made it and whether they are still here. An update under way counts
 * whoever started it.
 */
export const createPackageUpdates =
  (
    store: Pick<PackageSecurityStore, "automaticUpdates" | "updateUnderWay">,
  ): PackageUpdates =>
  async ({ workspaceId, updatesRepositoryId: repositoryId }) => {
    if (await store.updateUnderWay(workspaceId, repositoryId)) return null;
    const found = await store.automaticUpdates(workspaceId, repositoryId);
    return found && updatesBlock(found.name, found.packages);
  };
