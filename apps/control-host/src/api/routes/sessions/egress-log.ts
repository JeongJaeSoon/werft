import {
  agentIdParamsSchema,
  listAgentEgressLogQuerySchema,
  listEgressLogResponseSchema,
  listWorkspaceEgressLogQuerySchema,
} from "@werft-ai/contracts";
import type { EgressLogReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerEgressLogRoutes(
  router: ApiRouter,
  service: EgressLogReadService,
) {
  apiRoute(router, "listWorkspaceEgressLog", async (context) => {
    const query = requireQuery(context, listWorkspaceEgressLogQuerySchema);
    const page = await mapped(() =>
      service.listWorkspaceEgressLog(context.get("caller"), query),
    );
    return jsonWithSchema(context, listEgressLogResponseSchema, page);
  });

  apiRoute(router, "listAgentEgressLog", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listAgentEgressLogQuerySchema);
    const page = await mapped(() =>
      service.listAgentEgressLog(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(context, listEgressLogResponseSchema, page);
  });
}
