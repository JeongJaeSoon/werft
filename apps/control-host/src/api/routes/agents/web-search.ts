import {
  agentIdParamsSchema,
  agentWebSearchRequestSchema,
  agentWebSearchSchema,
} from "@werft-ai/contracts";
import type { AgentWebSearchService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentWebSearchRoutes(
  router: ApiRouter,
  service: AgentWebSearchService,
) {
  apiRoute(router, "getAgentWebSearch", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await service.getAgentWebSearch(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentWebSearchSchema, read);
  });
  apiRoute(router, "putAgentWebSearch", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const saved = await service.putAgentWebSearch(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, agentWebSearchRequestSchema),
    );
    return jsonWithSchema(context, agentWebSearchSchema, saved);
  });
}
