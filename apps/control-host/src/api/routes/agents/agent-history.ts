import type { AgentHistoryService } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { agentHistoryApi } from "../../definitions/agents/agent-history.ts";
import { serve } from "../../serve.ts";

export function registerAgentHistoryRoutes(
  router: ApiRouter,
  service: AgentHistoryService,
) {
  serve(router, agentHistoryApi, {
    listAgentVersions: ({ caller, params, query }) =>
      service.versions(caller, params.id, query),
    listAgentSettingsHistory: ({ caller, params, query }) =>
      service.settingsHistory(caller, params.id, query),
  });
}
