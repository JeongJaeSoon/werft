import {
  agentIdParamsSchema,
  createEgressAllowRequestResponseSchema,
  createEgressAllowRequestSchema,
  decideEgressAllowRequestSchema,
  egressAllowRequestParamsSchema,
  egressAllowRequestSchema,
  listAgentEgressAllowRequestsQuerySchema,
  listAgentEgressAllowRequestsResponseSchema,
  listEgressAllowRequestsQuerySchema,
  listEgressAllowRequestsResponseSchema,
  returnOpenEgressAllowRequestsResponseSchema,
  returnOpenEgressAllowRequestsSchema,
} from "@werft-ai/contracts";
import type { EgressAllowRequestService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  mapped,
  requestTimeZone,
  requireParams,
  requireQuery,
} from "../errors.ts";

export function registerEgressAllowRequestRoutes(
  router: ApiRouter,
  service: EgressAllowRequestService,
) {
  apiRoute(router, "createEgressAllowRequest", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(context, createEgressAllowRequestSchema);
    const made = await mapped(() =>
      service.create(context.get("caller"), params.id, body),
    );
    return jsonWithSchema(
      context,
      createEgressAllowRequestResponseSchema,
      made,
      made.outcome === "created" ? 201 : 200,
    );
  });

  apiRoute(router, "listAgentEgressAllowRequests", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(
      context,
      listAgentEgressAllowRequestsQuerySchema,
    );
    const page = await mapped(() =>
      service.listOfAgent(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(
      context,
      listAgentEgressAllowRequestsResponseSchema,
      page,
    );
  });

  apiRoute(router, "listEgressAllowRequests", async (context) => {
    const query = requireQuery(context, listEgressAllowRequestsQuerySchema);
    const page = await mapped(() =>
      service.list(context.get("caller"), query, requestTimeZone(context)),
    );
    return jsonWithSchema(context, listEgressAllowRequestsResponseSchema, page);
  });

  apiRoute(router, "decideEgressAllowRequest", async (context) => {
    const params = requireParams(context, egressAllowRequestParamsSchema);
    const body = await parseJsonBody(context, decideEgressAllowRequestSchema);
    const request = await mapped(() =>
      service.decide(context.get("caller"), params.id, body),
    );
    return jsonWithSchema(context, egressAllowRequestSchema, request);
  });

  apiRoute(router, "returnOpenEgressAllowRequests", async (context) => {
    const body = await parseJsonBody(
      context,
      returnOpenEgressAllowRequestsSchema,
    );
    const returned = await mapped(() =>
      service.returnOpen(context.get("caller"), body.reason),
    );
    return jsonWithSchema(
      context,
      returnOpenEgressAllowRequestsResponseSchema,
      returned,
    );
  });
}
