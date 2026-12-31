import { withAlerts } from "./dependabot-packages.ts";
import type { PackageSecurityStore } from "./ports/package-security-store.ts";
import { updatesBlock } from "./repository-updates.ts";
import { packageKey } from "./vulnerable-packages.ts";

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
 * whoever started it, and so does a pull request of Dependabot's. What else
 * Dependabot found is told only where an owner had it included, and never from
 * an earlier read whose latest failed: a person may start from that, no run.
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
    const keyOf = (one: { registry: string; name: string; version: string }) =>
      packageKey(one.registry, one.name, one.version);
    const open = withAlerts(found.packages, found.alerts).filter(
      ({ pullRequest }) => pullRequest === null,
    );
    const openKeys = new Set(open.map(keyOf));
    const packages =
      found.includesAlerts && !found.stale
        ? open
        : found.packages.filter((one) => openKeys.has(keyOf(one)));
    if (packages.length === 0) {
      return { block: found.unread ? "source_unreadable" : "unchanged" };
    }
    return {
      block: null,
      say: (room) => updatesBlock(found.name, packages, room, found.unread),
    };
  };
