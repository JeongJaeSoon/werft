import { withAlerts } from "./dependabot-packages.ts";
import type { UpdateUnderWay } from "./ports/package-records.ts";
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
  | {
      block: "unchanged" | "source_unreadable";
      /** With `unchanged`: an update is open already. */
      underWay?: UpdateUnderWay;
    }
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
    const underWay = await store.updateUnderWay(workspaceId, repositoryId);
    if (underWay !== null) return { block: "unchanged", underWay };
    const found = await store.automaticUpdates(workspaceId, repositoryId);
    if (found === null) return { block: "unchanged" };
    const keyOf = (one: { registry: string; name: string; version: string }) =>
      packageKey(one.registry, one.name, one.version);
    const withTheirs = found.includesAlerts && !found.stale;
    const taken = new Set(found.packages.map(keyOf));
    const wanted = withAlerts(found.packages, found.alerts).filter(
      (one) => withTheirs || taken.has(keyOf(one)),
    );
    const open = wanted.filter(({ pullRequest }) => pullRequest === null);
    const openKeys = new Set(open.map(keyOf));
    const packages = withTheirs
      ? open
      : found.packages.filter((one) => openKeys.has(keyOf(one)));
    if (packages.length === 0) {
      if (found.unread) return { block: "source_unreadable" };
      const [theirs] = wanted;
      if (theirs === undefined) return { block: "unchanged" };
      return {
        block: "unchanged",
        underWay: {
          by: "pull_request",
          sessionId: null,
          pullRequest: found.includesAlerts ? theirs.pullRequest : null,
        },
      };
    }
    return {
      block: null,
      say: (room) => updatesBlock(found.name, packages, room, found.unread),
    };
  };
