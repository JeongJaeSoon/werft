import {
  agentIdParamsSchema,
  agentMcpConnectionResponseSchema,
  agentWorkspaceMcpServerListSchema,
  agentWorkspaceMcpToolsParamsSchema,
  completeWorkspaceMcpOAuthRequestSchema,
  disconnectAgentMcpConnectionResponseSchema,
  putAgentWorkspaceMcpServersRequestSchema,
  putAgentWorkspaceMcpServersResponseSchema,
  putAgentWorkspaceMcpToolsRequestSchema,
  putAgentWorkspaceMcpToolsResponseSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  startWorkspaceMcpOAuthResponseSchema,
} from "@werft-ai/contracts";
import type { AgentWorkspaceMcpService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams } from "../../errors.ts";

export function registerAgentWorkspaceMcpRoutes(
  router: ApiRouter,
  service: AgentWorkspaceMcpService,
) {
  apiRoute(router, "listAgentWorkspaceMcpServers", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      agentWorkspaceMcpServerListSchema,
      await service.list(context.get("caller"), params.id),
    );
  });

  apiRoute(router, "putAgentWorkspaceMcpServers", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      putAgentWorkspaceMcpServersRequestSchema,
    );
    return jsonWithSchema(
      context,
      putAgentWorkspaceMcpServersResponseSchema,
      await service.put(context.get("caller"), params.id, body),
    );
  });

  apiRoute(router, "putAgentWorkspaceMcpTools", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(
      context,
      putAgentWorkspaceMcpToolsRequestSchema,
    );
    return jsonWithSchema(
      context,
      putAgentWorkspaceMcpToolsResponseSchema,
      await service.putTools(
        context.get("caller"),
        params.id,
        params.server_id,
        body,
      ),
    );
  });

  apiRoute(router, "putAgentMcpToken", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpBearerTokenRequestSchema,
    );
    return jsonWithSchema(
      context,
      agentMcpConnectionResponseSchema,
      await service.putConnectionToken(
        context.get("caller"),
        params.id,
        params.server_id,
        body,
      ),
    );
  });

  apiRoute(router, "startAgentMcpOAuth", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      startWorkspaceMcpOAuthResponseSchema,
      await service.startConnectionOAuth(
        context.get("caller"),
        params.id,
        params.server_id,
      ),
    );
  });

  apiRoute(router, "completeAgentMcpOAuth", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(
      context,
      completeWorkspaceMcpOAuthRequestSchema,
    );
    return jsonWithSchema(
      context,
      agentMcpConnectionResponseSchema,
      await service.completeConnectionOAuth(
        context.get("caller"),
        params.id,
        params.server_id,
        body,
      ),
    );
  });

  apiRoute(router, "disconnectAgentMcp", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      disconnectAgentMcpConnectionResponseSchema,
      await service.disconnectConnection(
        context.get("caller"),
        params.id,
        params.server_id,
      ),
    );
  });
}
