import {
  agentIdParamsSchema,
  agentPublicWebReadSchema,
  publicWebReadRequestSchema,
} from "@werft-ai/contracts";
import type { AgentPublicWebReadService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentPublicWebReadRoutes(
  router: ApiRouter,
  service: AgentPublicWebReadService,
) {
  apiRoute(router, "getAgentPublicWebRead", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await service.getAgentPublicWebRead(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, agentPublicWebReadSchema, read);
  });
  apiRoute(router, "putAgentPublicWebRead", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    // The body is read once the caller may save it.
    const saved = await service.putAgentPublicWebRead(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, publicWebReadRequestSchema),
    );
    return jsonWithSchema(context, agentPublicWebReadSchema, saved);
  });
}
