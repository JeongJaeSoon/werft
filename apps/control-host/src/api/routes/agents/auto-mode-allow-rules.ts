import type { AutoModeAllowRuleService, Caller } from "@werft-ai/platform";
import type { ApiRouter } from "../../app.ts";
import { autoModeAllowRulesApi } from "../../definitions/agents/auto-mode-allow-rules.ts";
import { serve } from "../../serve.ts";

const inWorkspace = (id: string) => ({
  workspaceId: id.toLowerCase(),
  agentId: null,
});
const inAgent = (caller: Caller, agentId: string) => ({
  workspaceId: caller.ownerId,
  agentId,
});

export function registerAutoModeAllowRuleRoutes(
  router: ApiRouter,
  service: AutoModeAllowRuleService,
) {
  serve(router, autoModeAllowRulesApi, {
    listWorkspaceAutoModeAllowRules: ({ caller, params }) =>
      service.ofWorkspace(caller, inWorkspace(params.id).workspaceId),
    addWorkspaceAutoModeAllowRule: ({ caller, params, readBody }) =>
      service.add(caller, inWorkspace(params.id), readBody),
    editWorkspaceAutoModeAllowRule: ({ caller, params, readBody }) =>
      service.edit(caller, inWorkspace(params.id), params.rule_id, readBody),
    deleteWorkspaceAutoModeAllowRule: ({ caller, params }) =>
      service.remove(caller, inWorkspace(params.id), params.rule_id),

    listAgentAutoModeAllowRules: ({ caller, params }) =>
      service.ofAgent(caller, params.id),
    listAgentAutoModeAllowRuleChanges: ({ caller, params }) =>
      service.changesOfAgent(caller, params.id),
    addAgentAutoModeAllowRule: ({ caller, params, readBody }) =>
      service.add(caller, inAgent(caller, params.id), readBody),
    editAgentAutoModeAllowRule: ({ caller, params, readBody }) =>
      service.edit(
        caller,
        inAgent(caller, params.id),
        params.rule_id,
        readBody,
      ),
    deleteAgentAutoModeAllowRule: ({ caller, params }) =>
      service.remove(caller, inAgent(caller, params.id), params.rule_id),
  });
}
