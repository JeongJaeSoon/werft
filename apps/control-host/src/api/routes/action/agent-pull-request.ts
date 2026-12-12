import {
  agentIdParamsSchema,
  agentPullRequestResponseSchema,
} from "@werft-ai/contracts";
import {
  type AgentPullRequestService,
  refuseRetiredPullRequestSettings,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentPullRequestRoutes(
  router: ApiRouter,
  service: AgentPullRequestService,
) {
  apiRoute(router, "getAgentPullRequestSettings", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      agentPullRequestResponseSchema,
      await service.get(context.get("caller"), params.id),
    );
  });

  // Retired; 410 until the route is removed.
  apiRoute(router, "putAgentPullRequestSettings", async (context) =>
    refuseRetiredPullRequestSettings(context.get("caller")),
  );
}
