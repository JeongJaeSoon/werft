import {
  agentIdParamsSchema,
  type EgressRequestFileQuery,
  egressRequestFileQuerySchema,
  listEgressAccessesQuerySchema,
  listEgressAccessSummariesResponseSchema,
  listEgressRequestsQuerySchema,
  listEgressRequestsResponseSchema,
  listSessionEgressAccessesResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { EgressAccessReadService } from "@werft-ai/platform";
import type { Context } from "hono";
import {
  type ApiEnvironment,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
} from "../../app.ts";
import { csvDownload } from "../csv-file.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";
import {
  egressRequestsHeading,
  egressRequestsLines,
} from "./egress-requests-file.ts";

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

  apiRoute(router, "listWorkspaceEgressRequests", async (context) => {
    const query = requireQuery(context, listEgressRequestsQuerySchema);
    const page = await mapped(() =>
      service.listWorkspaceEgressRequests(context.get("caller"), query),
    );
    return jsonWithSchema(context, listEgressRequestsResponseSchema, page);
  });

  apiRoute(router, "listAgentEgressRequests", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listEgressRequestsQuerySchema);
    const page = await mapped(() =>
      service.listAgentEgressRequests(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(context, listEgressRequestsResponseSchema, page);
  });

  const download = (
    context: Context<ApiEnvironment>,
    agentId: string | null,
    { language, ...query }: EgressRequestFileQuery,
  ) =>
    mapped(() =>
      csvDownload(context, {
        name: "secret-requests",
        heading: egressRequestsHeading(language),
        chunks: service.exportEgressRequests(
          context.get("caller"),
          agentId,
          query,
        ),
        linesOf: (requests) => egressRequestsLines(language, requests),
      }),
    );

  apiRoute(router, "downloadWorkspaceEgressRequests", (context) => {
    const query = requireQuery(context, egressRequestFileQuerySchema);
    return download(context, null, query);
  });

  apiRoute(router, "downloadAgentEgressRequests", (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, egressRequestFileQuerySchema);
    return download(context, params.id, query);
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
