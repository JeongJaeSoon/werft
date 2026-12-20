import {
  reenableWorkspaceResponseSchema,
  workspaceEmergencyStopRequestSchema,
  workspaceEmergencyStopResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { WorkspaceEmergencyStopService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerWorkspaceEmergencyStopRoutes(
  router: ApiRouter,
  deps: { service: WorkspaceEmergencyStopService; logger?: StructuredLogger },
) {
  const { service, logger } = deps;

  apiRoute(router, "emergencyStopWorkspace", async (context) => {
    const params = requireParams(context, workspaceParamsSchema);
    const body = await parseJsonBody(
      context,
      workspaceEmergencyStopRequestSchema,
    );
    // Principals carry lowercase ids, and the policy compares strings.
    const stopped = await service.emergencyStopWorkspace(
      context.get("caller"),
      params.id.toLowerCase(),
      body,
    );
    // Ids and counts only: the reason is the receipt's.
    logger?.warn("Workspace emergency-stopped", {
      workspace_id: stopped.workspace_id,
      receipt_id: stopped.receipt_id,
      stopped_sessions: stopped.stopped.sessions,
      stopped_turns: stopped.stopped.turns,
      cancelled_posts: stopped.stopped.posts,
    });
    return jsonWithSchema(
      context,
      workspaceEmergencyStopResponseSchema,
      stopped,
    );
  });

  apiRoute(router, "reenableWorkspace", async (context) => {
    const params = requireParams(context, workspaceParamsSchema);
    const body = await parseJsonBody(
      context,
      workspaceEmergencyStopRequestSchema,
    );
    const reenabled = await service.reenableWorkspace(
      context.get("caller"),
      params.id.toLowerCase(),
      body,
    );
    logger?.warn("Workspace turned on after an emergency stop", {
      workspace_id: reenabled.workspace_id,
      receipt_id: reenabled.receipt_id,
      replayed: reenabled.receipt_id === null,
    });
    return jsonWithSchema(context, reenableWorkspaceResponseSchema, reenabled);
  });
}
