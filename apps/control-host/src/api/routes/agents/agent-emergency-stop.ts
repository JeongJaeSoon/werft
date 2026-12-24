import {
  agentEmergencyStopPreviewSchema,
  agentEmergencyStopRequestSchema,
  agentEmergencyStopResponseSchema,
  agentIdParamsSchema,
  reenableAgentResponseSchema,
} from "@werft-ai/contracts";
import type { StructuredLogger } from "@werft-ai/observability";
import type { AgentEmergencyStopService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentEmergencyStopRoutes(
  router: ApiRouter,
  deps: { service: AgentEmergencyStopService; logger?: StructuredLogger },
) {
  const { service, logger } = deps;

  apiRoute(router, "previewAgentEmergencyStop", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const preview = await service.previewAgentEmergencyStop(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentEmergencyStopPreviewSchema, preview);
  });

  apiRoute(router, "emergencyStopAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, agentEmergencyStopRequestSchema);
    const stopped = await service.emergencyStopAgent(
      context.get("caller"),
      params.id,
      body,
    );
    // Ids and counts only: the reason is the receipt's.
    logger?.warn("Agent emergency-stopped", {
      agent_id: stopped.agent_id,
      receipt_id: stopped.receipt_id,
      stopped_sessions: stopped.stopped.sessions,
      stopped_turns: stopped.stopped.turns,
      cancelled_posts: stopped.stopped.posts,
    });
    return jsonWithSchema(context, agentEmergencyStopResponseSchema, stopped);
  });

  apiRoute(router, "reenableAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, agentEmergencyStopRequestSchema);
    const reenabled = await service.reenableAgent(
      context.get("caller"),
      params.id,
      body,
    );
    logger?.warn("Agent turned on after an emergency stop", {
      agent_id: reenabled.agent_id,
      receipt_id: reenabled.receipt_id,
      replayed: reenabled.receipt_id === null,
    });
    return jsonWithSchema(context, reenableAgentResponseSchema, reenabled);
  });
}
