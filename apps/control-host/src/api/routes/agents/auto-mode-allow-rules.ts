import {
  agentAutoModeAllowRuleParamsSchema,
  agentAutoModeAllowRulesSchema,
  agentIdParamsSchema,
  autoModeAllowRuleChangesSchema,
  autoModeAllowRuleRequestSchema,
  deletedAutoModeAllowRuleSchema,
  savedAutoModeAllowRuleSchema,
  workspaceAutoModeAllowRuleParamsSchema,
  workspaceAutoModeAllowRulesSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import type { AutoModeAllowRuleService } from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

type Request = Context<ApiEnvironment>;

const inWorkspace = (id: string) => ({
  workspaceId: id.toLowerCase(),
  agentId: null,
});
const inAgent = (context: Request, agentId: string) => ({
  workspaceId: context.get("caller").ownerId,
  agentId,
});
// Read once the caller may write here.
const body = (context: Request) => () =>
  parseJsonBody(context, autoModeAllowRuleRequestSchema);

export function registerAutoModeAllowRuleRoutes(
  router: ApiRouter,
  service: AutoModeAllowRuleService,
) {
  apiRoute(router, "listWorkspaceAutoModeAllowRules", async (context) => {
    const { workspaceId } = inWorkspace(
      requireParams(context, workspaceParamsSchema).id,
    );
    const rules = await service.ofWorkspace(context.get("caller"), workspaceId);
    return jsonWithSchema(context, workspaceAutoModeAllowRulesSchema, rules);
  });
  apiRoute(router, "addWorkspaceAutoModeAllowRule", async (context) => {
    const { id } = requireParams(context, workspaceParamsSchema);
    const saved = await service.add(
      context.get("caller"),
      inWorkspace(id),
      body(context),
    );
    return jsonWithSchema(context, savedAutoModeAllowRuleSchema, saved, 201);
  });
  apiRoute(router, "editWorkspaceAutoModeAllowRule", async (context) => {
    const params = requireParams(
      context,
      workspaceAutoModeAllowRuleParamsSchema,
    );
    const saved = await service.edit(
      context.get("caller"),
      inWorkspace(params.id),
      params.rule_id,
      body(context),
    );
    return jsonWithSchema(context, savedAutoModeAllowRuleSchema, saved);
  });
  apiRoute(router, "deleteWorkspaceAutoModeAllowRule", async (context) => {
    const params = requireParams(
      context,
      workspaceAutoModeAllowRuleParamsSchema,
    );
    const deleted = await service.remove(
      context.get("caller"),
      inWorkspace(params.id),
      params.rule_id,
    );
    return jsonWithSchema(context, deletedAutoModeAllowRuleSchema, deleted);
  });

  apiRoute(router, "listAgentAutoModeAllowRules", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    const rules = await service.ofAgent(context.get("caller"), id);
    return jsonWithSchema(context, agentAutoModeAllowRulesSchema, rules);
  });
  apiRoute(router, "listAgentAutoModeAllowRuleChanges", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    const changes = await service.changesOfAgent(context.get("caller"), id);
    return jsonWithSchema(context, autoModeAllowRuleChangesSchema, changes);
  });
  apiRoute(router, "addAgentAutoModeAllowRule", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    const saved = await service.add(
      context.get("caller"),
      inAgent(context, id),
      body(context),
    );
    return jsonWithSchema(context, savedAutoModeAllowRuleSchema, saved, 201);
  });
  apiRoute(router, "editAgentAutoModeAllowRule", async (context) => {
    const params = requireParams(context, agentAutoModeAllowRuleParamsSchema);
    const saved = await service.edit(
      context.get("caller"),
      inAgent(context, params.id),
      params.rule_id,
      body(context),
    );
    return jsonWithSchema(context, savedAutoModeAllowRuleSchema, saved);
  });
  apiRoute(router, "deleteAgentAutoModeAllowRule", async (context) => {
    const params = requireParams(context, agentAutoModeAllowRuleParamsSchema);
    const deleted = await service.remove(
      context.get("caller"),
      inAgent(context, params.id),
      params.rule_id,
    );
    return jsonWithSchema(context, deletedAutoModeAllowRuleSchema, deleted);
  });
}
