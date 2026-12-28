import type {
  PermissionPolicy,
  PermissionPolicySnapshot,
  PermissionSource,
  ReplaceWorkspacePermissionsRequest,
  WorkspacePermissions,
} from "@werft-ai/contracts";
import type { ActingManager } from "./identity-store.ts";

export interface PermissionReader {
  /** Read the latest policy and active team memberships in the same database snapshot. */
  sources(workspaceId: string, userId: string): Promise<PermissionSource[]>;
}

export type PermissionDirectory = Omit<WorkspacePermissions, "matrix"> & {
  /** The revision before the current one; an undo saves it again. */
  previous: PermissionPolicy | null;
};

export interface PermissionStore extends PermissionReader {
  directory(workspaceId: string): Promise<PermissionDirectory>;
  teamIds(workspaceId: string, userId: string): Promise<ReadonlySet<string>>;
  /**
   * Recheck the manager, revision and live assignment targets under lock.
   * Only a changed document advances the revision.
   */
  replace(
    actor: ActingManager,
    next: ReplaceWorkspacePermissionsRequest,
  ): Promise<PermissionPolicySnapshot>;
}
