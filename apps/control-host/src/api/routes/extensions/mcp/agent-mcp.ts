import {
  agentIdParamsSchema,
  agentMcpConnectionResponseSchema,
  agentWorkspaceMcpServerListSchema,
  agentWorkspaceMcpToolsParamsSchema,
  completeWorkspaceMcpOAuthRequestSchema,
  disconnectAgentMcpConnectionResponseSchema,
  mcpAccountFoldersSchema,
  mcpConnectionImpactSchema,
  mcpDefaultFolderSchema,
  mcpFolderChoicesQuerySchema,
  mcpFolderListSchema,
  putAgentWorkspaceMcpServersRequestSchema,
  putAgentWorkspaceMcpServersResponseSchema,
  putAgentWorkspaceMcpToolsRequestSchema,
  putAgentWorkspaceMcpToolsResponseSchema,
  putMcpDefaultFolderRequestSchema,
  putMcpDefaultFolderResponseSchema,
  putMcpServiceAccountRequestSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  startWorkspaceMcpOAuthResponseSchema,
} from "@werft-ai/contracts";
import type {
  AgentWorkspaceMcpService,
  WorkspaceMcpService,
} from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams, requireQuery } from "../../errors.ts";

export function registerAgentWorkspaceMcpRoutes(
  router: ApiRouter,
  service: AgentWorkspaceMcpService,
  connections: Pick<
    WorkspaceMcpService,
    | "putAgentBearerToken"
    | "putAgentServiceAccount"
    | "listAgentFolders"
    | "agentFolderChoices"
    | "getAgentDefaultFolder"
    | "putAgentDefaultFolder"
    | "getAgentImpact"
    | "startAgentOAuth"
    | "completeAgentOAuth"
    | "refreshAgentTools"
    | "disconnectAgent"
  >,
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

  // The agent's own connection is written with the workspace server's steps;
  // the answer is the agent's tab as it reads after.
  apiRoute(router, "putAgentMcpToken", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpBearerTokenRequestSchema,
    );
    const caller = context.get("caller");
    await connections.putAgentBearerToken(
      caller,
      params.id,
      params.server_id,
      body,
    );
    return jsonWithSchema(context, agentMcpConnectionResponseSchema, {
      servers: await service.list(caller, params.id),
    });
  });

  apiRoute(router, "putAgentMcpServiceAccount", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(
      context,
      putMcpServiceAccountRequestSchema,
    );
    const caller = context.get("caller");
    await connections.putAgentServiceAccount(
      caller,
      params.id,
      params.server_id,
      body,
    );
    return jsonWithSchema(context, agentMcpConnectionResponseSchema, {
      servers: await service.list(caller, params.id),
    });
  });

  apiRoute(router, "listAgentMcpFolders", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      mcpAccountFoldersSchema,
      await connections.listAgentFolders(
        context.get("caller"),
        params.id,
        params.server_id,
      ),
    );
  });

  apiRoute(router, "listAgentMcpFolderChoices", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const { name } = requireQuery(context, mcpFolderChoicesQuerySchema);
    return jsonWithSchema(
      context,
      mcpFolderListSchema,
      await connections.agentFolderChoices(
        context.get("caller"),
        params.id,
        params.server_id,
        name,
      ),
    );
  });

  apiRoute(router, "getAgentMcpDefaultFolder", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      mcpDefaultFolderSchema,
      await connections.getAgentDefaultFolder(
        context.get("caller"),
        params.id,
        params.server_id,
      ),
    );
  });

  apiRoute(router, "putAgentMcpDefaultFolder", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const body = await parseJsonBody(context, putMcpDefaultFolderRequestSchema);
    return jsonWithSchema(
      context,
      putMcpDefaultFolderResponseSchema,
      await connections.putAgentDefaultFolder(
        context.get("caller"),
        params.id,
        params.server_id,
        body,
      ),
    );
  });

  apiRoute(router, "getAgentMcpImpact", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      mcpConnectionImpactSchema,
      await connections.getAgentImpact(
        context.get("caller"),
        params.id,
        params.server_id,
      ),
    );
  });

  apiRoute(router, "startAgentMcpOAuth", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    return jsonWithSchema(
      context,
      startWorkspaceMcpOAuthResponseSchema,
      await connections.startAgentOAuth(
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
    const caller = context.get("caller");
    await connections.completeAgentOAuth(
      caller,
      params.id,
      params.server_id,
      body,
    );
    return jsonWithSchema(context, agentMcpConnectionResponseSchema, {
      servers: await service.list(caller, params.id),
    });
  });

  apiRoute(router, "refreshAgentMcpTools", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const caller = context.get("caller");
    const changes = await connections.refreshAgentTools(
      caller,
      params.id,
      params.server_id,
    );
    const { items } = await service.list(caller, params.id);
    return jsonWithSchema(context, agentMcpConnectionResponseSchema, {
      servers: {
        items: items.map((server) =>
          server.server_id === params.server_id && server.agent_connection
            ? {
                ...server,
                agent_connection: { ...server.agent_connection, ...changes },
              }
            : server,
        ),
      },
    });
  });

  apiRoute(router, "disconnectAgentMcp", async (context) => {
    const params = requireParams(context, agentWorkspaceMcpToolsParamsSchema);
    const caller = context.get("caller");
    const revoked = await connections.disconnectAgent(
      caller,
      params.id,
      params.server_id,
    );
    return jsonWithSchema(context, disconnectAgentMcpConnectionResponseSchema, {
      servers: await service.list(caller, params.id),
      revoked,
    });
  });
}
