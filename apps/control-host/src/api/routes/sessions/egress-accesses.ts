import {
  agentIdParamsSchema,
  listEgressAccessesQuerySchema,
  listEgressAccessSummariesResponseSchema,
  listSessionEgressAccessesResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { EgressAccessReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerEgressAccessRoutes(
  router: ApiRouter,
  service: EgressAccessReadService,
) {
  apiRoute(router, "listSessionEgressAccesses", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, listEgressAccessesQuerySchema);
    const page = await mapped(() =>
      service.listSessionEgressAccesses(
        context.get("caller"),
        params.id.toLowerCase(),
        query,
      ),
    );
    return jsonWithSchema(
      context,
      listSessionEgressAccessesResponseSchema,
      page,
    );
  });

  apiRoute(router, "listWorkspaceEgressAccesses", async (context) => {
    const query = requireQuery(context, listEgressAccessesQuerySchema);
    const page = await mapped(() =>
      service.listWorkspaceEgressAccesses(context.get("caller"), query),
    );
    return jsonWithSchema(
      context,
      listEgressAccessSummariesResponseSchema,
      page,
    );
  });

  apiRoute(router, "listAgentEgressAccesses", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listEgressAccessesQuerySchema);
    const page = await mapped(() =>
      service.listAgentEgressAccesses(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(
      context,
      listEgressAccessSummariesResponseSchema,
      page,
    );
  });
}
