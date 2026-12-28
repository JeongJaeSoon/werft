import {
  type AuthorizationPolicy,
  callerFor,
} from "../access-control/index.ts";
import { viewerFor } from "../sessions/index.ts";
import type { PackageSecurityStore } from "./ports/package-security-store.ts";
import { updatesBlock } from "./repository-updates.ts";

/** What a routine's run that updates a repository is told; null for nothing to do. */
export type PackageUpdates = (routine: {
  workspaceId: string;
  createdByUserId: string | null;
  updatesRepositoryId: string;
}) => Promise<string | null>;

/**
 * Reads the updates as whoever made the routine sees them on the screen now.
 * An update under way counts whoever started it.
 */
export const createPackageUpdates =
  (deps: {
    authorization: AuthorizationPolicy;
    store: Pick<PackageSecurityStore, "updates" | "updateUnderWay">;
  }): PackageUpdates =>
  async ({
    workspaceId,
    createdByUserId,
    updatesRepositoryId: repositoryId,
  }) => {
    if (
      createdByUserId === null ||
      (await deps.store.updateUnderWay(workspaceId, repositoryId))
    ) {
      return null;
    }
    const { viewer } = await viewerFor(
      deps.authorization,
      // The policy reads the person again and holds them to what it finds.
      callerFor(
        {
          kind: "user",
          id: createdByUserId,
          workspace_id: workspaceId,
          role: "member",
          scopes: [],
        },
        { kind: "api" },
        crypto.randomUUID(),
      ),
    );
    const [row] = await deps.store.updates({
      workspaceId,
      viewer,
      repositoryId,
    });
    return row === undefined || row.packages.length === 0
      ? null
      : updatesBlock(row.name, row.packages);
  };
