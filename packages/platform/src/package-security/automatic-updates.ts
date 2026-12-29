import type { PackageSecurityStore } from "./ports/package-security-store.ts";
import { updatesBlock } from "./repository-updates.ts";

/**
 * What a routine's run that updates a repository is told, in at most `room`
 * bytes; or why none opens: there is nothing to do, or what the repository's
 * lockfiles hold could not be told.
 */
export type PackageUpdates = (routine: {
  workspaceId: string;
  updatesRepositoryId: string;
}) => Promise<
  | { block: "unchanged" | "source_unreadable" }
  | { block: null; say(room: number): string }
>;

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
    if (await store.updateUnderWay(workspaceId, repositoryId)) {
      return { block: "unchanged" };
    }
    const found = await store.automaticUpdates(workspaceId, repositoryId);
    if (found === null) return { block: "unchanged" };
    if (found === "unread") return { block: "source_unreadable" };
    return {
      block: null,
      say: (room) => updatesBlock(found.name, found.packages, room),
    };
  };
