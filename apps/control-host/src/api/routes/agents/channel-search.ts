import {
  agentChannelSearchRequestSchema,
  agentChannelSearchSchema,
  agentIdParamsSchema,
} from "@werft-ai/contracts";
import type { AgentChannelSearchService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentChannelSearchRoutes(
  router: ApiRouter,
  service: AgentChannelSearchService,
) {
  apiRoute(router, "getAgentChannelSearch", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await service.getAgentChannelSearch(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentChannelSearchSchema, read);
  });
  apiRoute(router, "putAgentChannelSearch", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const saved = await service.putAgentChannelSearch(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, agentChannelSearchRequestSchema),
    );
    return jsonWithSchema(context, agentChannelSearchSchema, saved);
  });
}
