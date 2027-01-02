import type { AgentBuiltinToolsService } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { builtinToolsApi } from "../../definitions/agents/builtin-tools.ts";
import { serve } from "../../serve.ts";

export function registerAgentBuiltinToolsRoutes(
  router: ApiRouter,
  service: AgentBuiltinToolsService,
) {
  serve(router, builtinToolsApi, {
    getAgentBuiltinTools: ({ caller, params }) =>
      service.get(caller, params.id),
    putAgentBuiltinTools: ({ caller, params, readBody }) =>
      service.put(caller, params.id, readBody),
  });
}
