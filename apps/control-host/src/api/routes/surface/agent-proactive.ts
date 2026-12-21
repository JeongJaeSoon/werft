import {
  agentIdParamsSchema,
  agentProactiveSchema,
  setAgentProactiveRequestSchema,
} from "@werft-ai/contracts";
import type { AgentProactiveService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

export function registerAgentProactiveRoutes(
  router: ApiRouter,
  service: AgentProactiveService,
) {
  apiRoute(router, "getAgentProactive", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await service.read(context.get("caller"), params.id);
    return jsonWithSchema(context, agentProactiveSchema, read);
  });

  apiRoute(router, "setAgentProactive", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, setAgentProactiveRequestSchema);
    const saved = await service.set(
      context.get("caller"),
      params.id,
      body.enabled,
    );
    return jsonWithSchema(context, agentProactiveSchema, saved);
  });
}
