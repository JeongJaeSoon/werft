import type {
  ReenableWorkspaceResponse,
  WorkspaceEmergencyStopRequest,
  WorkspaceEmergencyStopResponse,
} from "@werft-ai/contracts";
import { MANAGEMENT_ROLES } from "./action-rules.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type { WorkspaceEmergencyStopStore } from "./ports/workspace-settings.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

// The one place who may stop the workspace is decided: the policy's rule
// for this action, and the same roles read again under the store's locks.
const ACTION = "workspace.emergency_stop";
const MANAGERS = MANAGEMENT_ROLES[ACTION] ?? [];

/**
 * Stopping all of a workspace's work at once, and turning it on again, by a
 * signed-in admin of it: never an API key.
 */
export function createWorkspaceEmergencyStopService(deps: {
  authorization: AuthorizationPolicy;
  store: WorkspaceEmergencyStopStore;
}) {
  const { authorization, store } = deps;

  // Asked of the workspace named, not of the caller's own: an admin of
  // another workspace is answered as of one that is not there, and every
  // attempt leaves a decision row. The rule lets in a signed-in person only:
  // a key holds no role.
  const admin = async (caller: Caller, workspaceId: string) => {
    const decision = await authorization.authorize({
      subject: caller.subject,
      action: ACTION,
      resource: {
        kind: "workspace",
        id: workspaceId,
        owner_scope: workspaceId,
      },
      request_id: caller.requestId,
    });
    if (decision.reason_code === "not_found") throw NOT_FOUND();
    const principal = caller.subject.principal;
    if (decision.outcome !== "allow" || principal?.kind !== "user") {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only an admin of the workspace, signed in, stops it or turns it on",
        undefined,
        { reason_code: decision.reason_code },
      );
    }
    return {
      workspaceId,
      actorUserId: principal.id,
      principal: caller,
      managerRoles: MANAGERS,
    };
  };

  return {
    async emergencyStopWorkspace(
      caller: Caller,
      workspaceId: string,
      request: WorkspaceEmergencyStopRequest,
    ): Promise<WorkspaceEmergencyStopResponse> {
      const input = await admin(caller, workspaceId);
      const result = await store.stop({ ...input, reason: request.reason });
      if (result.outcome === "already_stopped") {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "The workspace is emergency-stopped already",
        );
      }
      if (result.outcome !== "stopped") throw NOT_FOUND();
      return {
        workspace_id: workspaceId,
        stopped: result.stopped,
        receipt_id: result.receiptId,
      };
    },

    async reenableWorkspace(
      caller: Caller,
      workspaceId: string,
      request: WorkspaceEmergencyStopRequest,
    ): Promise<ReenableWorkspaceResponse> {
      const input = await admin(caller, workspaceId);
      const result = await store.reenable({ ...input, reason: request.reason });
      if (result.outcome !== "reenabled") throw NOT_FOUND();
      return { workspace_id: workspaceId, receipt_id: result.receiptId };
    },
  };
}

export type WorkspaceEmergencyStopService = ReturnType<
  typeof createWorkspaceEmergencyStopService
>;
