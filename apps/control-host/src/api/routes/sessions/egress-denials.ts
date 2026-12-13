import {
  agentIdParamsSchema,
  listEgressDenialSummariesQuerySchema,
  listEgressDenialSummariesResponseSchema,
  listSessionEgressDenialsQuerySchema,
  listSessionEgressDenialsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { EgressDenialReadService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerSessionEgressDenialRoutes(
  router: ApiRouter,
  service: EgressDenialReadService,
) {
  apiRoute(router, "listSessionEgressDenials", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, listSessionEgressDenialsQuerySchema);
    const page = await mapped(() =>
      service.listSessionEgressDenials(
        context.get("caller"),
        params.id.toLowerCase(),
        query,
      ),
    );
    return jsonWithSchema(
      context,
      listSessionEgressDenialsResponseSchema,
      page,
    );
  });

  apiRoute(router, "listWorkspaceEgressDenials", async (context) => {
    const query = requireQuery(context, listEgressDenialSummariesQuerySchema);
    const page = await mapped(() =>
      service.listWorkspaceEgressDenials(context.get("caller"), query),
    );
    return jsonWithSchema(
      context,
      listEgressDenialSummariesResponseSchema,
      page,
    );
  });

  apiRoute(router, "listAgentEgressDenials", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listEgressDenialSummariesQuerySchema);
    const page = await mapped(() =>
      service.listAgentEgressDenials(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(
      context,
      listEgressDenialSummariesResponseSchema,
      page,
    );
  });
}
