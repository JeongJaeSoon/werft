import type { ImagePackageList } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  requirePermitted,
} from "../access-control/index.ts";
import type { ImagePackagesStore } from "./ports/image-packages.ts";

/**
 * The package lists this installation's worker images announced, read by any
 * member of the workspace asking: the images serve every workspace alike.
 */
export function createImagePackagesReadService(deps: {
  authorization: AuthorizationPolicy;
  store: Pick<ImagePackagesStore, "list">;
}) {
  return {
    async list(caller: Caller): Promise<ImagePackageList> {
      await requirePermitted(deps.authorization, caller, "workspace.read", {
        kind: "workspace",
        id: caller.ownerId,
      });
      const kept = await deps.store.list();
      return {
        items: kept.map((one) => ({
          digest: one.digest,
          reported_at: one.reportedAt.toISOString(),
          packages: one.packages,
        })),
      };
    },
  };
}

export type ImagePackagesReadService = ReturnType<
  typeof createImagePackagesReadService
>;
