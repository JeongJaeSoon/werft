import {
  AGENT_SAVE_BODY_MAX_BYTES,
  activateAgentRequestSchema,
  activateAgentResponseSchema,
  agentDetailSchema,
  agentIdParamsSchema,
  countAgentsResponseSchema,
  createAgentReleaseRequestSchema,
  createAgentReleaseResponseSchema,
  createAgentRequestSchema,
  deleteAgentResponseSchema,
  listAgentsQuerySchema,
  listAgentsResponseSchema,
  listConnectionOptionsResponseSchema,
  listUsableAgentsQuerySchema,
  listUsableAgentsResponseSchema,
  saveAgentResponseSchema,
  updateAgentRequestSchema,
} from "@werft-ai/contracts";
import { type AgentService, NOT_FOUND } from "@werft-ai/platform";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

// A console tab opened on the last release still sends `release_id`. Taken for
// one release; beside a `settings_id` that says otherwise it is refused as an
// unknown field.
const activateBodySchema = z.preprocess((sent) => {
  if (typeof sent !== "object" || sent === null || !("release_id" in sent)) {
    return sent;
  }
  const { release_id, ...rest } = sent;
  return "settings_id" in rest && rest.settings_id !== release_id
    ? sent
    : { ...rest, settings_id: release_id };
}, activateAgentRequestSchema);

/**
 * Answers 404 for a deleted agent on every `/v1/agents/{id}` route, ahead
 * of their authorization: a workspace manager's decision never reads the
 * agent, so this is where the deleted one goes missing for everyone.
 * Registered before any agent route.
 */
export function refuseDeletedAgents(
  router: ApiRouter,
  deleted: (workspaceId: string, agentId: string) => Promise<boolean>,
) {
  const refuse: MiddlewareHandler<ApiEnvironment> = async (context, next) => {
    if (await deleted(context.get("ownerId"), context.req.param("id") ?? "")) {
      throw NOT_FOUND();
    }
    await next();
  };
  router.use("/agents/:id", refuse);
  router.use("/agents/:id/*", refuse);
}

export function registerAgentRoutes(
  router: ApiRouter,
  service: Omit<
    AgentService,
    | "resolveRelease"
    | "activeReleaseOf"
    | "activeReleaseOfAgent"
    | "notRunnableReason"
    | "rolloutRelease"
    | "migrateModel"
    | "migrateAgent"
    | "unlockTools"
    | "revertMigration"
  >,
) {
  apiRoute(router, "listAgents", async (context) => {
    const query = requireQuery(context, listAgentsQuerySchema);
    const page = await service.listAgents(context.get("caller"), query);
    return jsonWithSchema(context, listAgentsResponseSchema, page);
  });

  apiRoute(router, "listConnectionOptions", async (context) => {
    const options = await service.listConnections(context.get("caller"));
    return jsonWithSchema(
      context,
      listConnectionOptionsResponseSchema,
      options,
    );
  });

  apiRoute(router, "listUsableAgents", async (context) => {
    const query = requireQuery(context, listUsableAgentsQuerySchema);
    const usable = await service.listUsableAgents(context.get("caller"), query);
    return jsonWithSchema(context, listUsableAgentsResponseSchema, usable);
  });

  // Before getAgent, so "counts" is never read as an agent id.
  apiRoute(router, "countAgents", async (context) => {
    const counts = await service.countAgents(context.get("caller"));
    return jsonWithSchema(context, countAgentsResponseSchema, counts);
  });

  apiRoute(router, "createAgent", async (context) => {
    const body = await parseJsonBody(
      context,
      createAgentRequestSchema,
      AGENT_SAVE_BODY_MAX_BYTES,
    );
    const detail = await service.createAgent(context.get("caller"), body);
    const held = await service.actionsOn(context.get("caller"), null);
    return jsonWithSchema(
      context,
      saveAgentResponseSchema,
      { ...detail, ...held },
      201,
    );
  });

  apiRoute(router, "getAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const detail = await service.getAgent(context.get("caller"), params.id);
    const held = await service.actionsOn(
      context.get("caller"),
      detail.agent.id,
    );
    return jsonWithSchema(context, agentDetailSchema, { ...detail, ...held });
  });

  apiRoute(router, "updateAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      updateAgentRequestSchema,
      AGENT_SAVE_BODY_MAX_BYTES,
    );
    // Read before the save: an answer that fails after it would say it did not
    // happen.
    const held = await service.actionsOn(context.get("caller"), params.id);
    const detail = await service.updateAgent(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, saveAgentResponseSchema, {
      ...detail,
      ...held,
    });
  });

  apiRoute(router, "deleteAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const deleted = await service.deleteAgent(context.get("caller"), params.id);
    return jsonWithSchema(context, deleteAgentResponseSchema, deleted);
  });

  const saveSettings = async (context: Context<ApiEnvironment>) =>
    service.createRelease(
      context.get("caller"),
      requireParams(context, agentIdParamsSchema).id,
      await parseJsonBody(context, createAgentReleaseRequestSchema),
    );
  apiRoute(router, "saveAgentSettings", async (context) => {
    const saved = await saveSettings(context);
    return jsonWithSchema(context, createAgentReleaseResponseSchema, saved);
  });
  // Where a console tab opened on the last release still sends it. Taken for
  // one release.
  router.post("/agents/:id/releases", async (context) => {
    const saved = await saveSettings(context);
    return jsonWithSchema(context, createAgentReleaseResponseSchema, saved);
  });

  apiRoute(router, "activateAgent", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, activateBodySchema);
    const activated = await service.activateAgent(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, activateAgentResponseSchema, activated);
  });
}
