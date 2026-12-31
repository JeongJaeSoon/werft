import {
  completeWorkspaceMcpOAuthRequestSchema,
  connectWorkspaceMcpServerRequestSchema,
  createWorkspaceMcpServerRequestSchema,
  deleteWorkspaceMcpServerResponseSchema,
  disconnectWorkspaceMcpServerResponseSchema,
  discoverWorkspaceMcpServerRequestSchema,
  discoverWorkspaceMcpServerResponseSchema,
  mcpAccountFoldersSchema,
  mcpConnectionImpactSchema,
  mcpDefaultFolderSchema,
  mcpFolderChoicesQuerySchema,
  mcpFolderListSchema,
  mcpServerIconQuerySchema,
  putMcpDefaultFolderRequestSchema,
  putMcpDefaultFolderResponseSchema,
  putMcpServiceAccountRequestSchema,
  putWorkspaceMcpAcceptedAuthKindsRequestSchema,
  putWorkspaceMcpAcceptedAuthKindsResponseSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  putWorkspaceMcpConnectionLayersRequestSchema,
  putWorkspaceMcpDefaultInstallRequestSchema,
  putWorkspaceMcpDefaultInstallResponseSchema,
  putWorkspaceMcpOAuthClientRequestSchema,
  putWorkspaceMcpToolsRequestSchema,
  putWorkspaceMcpToolsResponseSchema,
  startWorkspaceMcpOAuthResponseSchema,
  workspaceMcpServerListSchema,
  workspaceMcpServerParamsSchema,
  workspaceMcpServerSchema,
} from "@werft-ai/contracts";
import type { WorkspaceMcpService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams, requireQuery } from "../../errors.ts";
import { outsideImage } from "../../outside-image.ts";

export function registerWorkspaceMcpServerRoutes(
  router: ApiRouter,
  service: WorkspaceMcpService,
) {
  apiRoute(router, "listWorkspaceMcpServers", async (context) => {
    const listed = await service.list(context.get("caller"));
    return jsonWithSchema(context, workspaceMcpServerListSchema, listed);
  });

  apiRoute(router, "discoverWorkspaceMcpServer", async (context) => {
    const body = await parseJsonBody(
      context,
      discoverWorkspaceMcpServerRequestSchema,
    );
    const found = await service.discover(
      context.get("caller"),
      body.url,
      body.acknowledge_private === true,
    );
    return jsonWithSchema(
      context,
      discoverWorkspaceMcpServerResponseSchema,
      found,
    );
  });

  apiRoute(router, "createWorkspaceMcpServer", async (context) => {
    const body = await parseJsonBody(
      context,
      createWorkspaceMcpServerRequestSchema,
    );
    const created = await service.create(context.get("caller"), body);
    return jsonWithSchema(context, workspaceMcpServerSchema, created, 201);
  });

  apiRoute(router, "connectWorkspaceMcpServer", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      connectWorkspaceMcpServerRequestSchema,
    );
    const connected = await service.connect(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, connected);
  });

  apiRoute(router, "deleteWorkspaceMcpServer", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const deleted = await service.delete(context.get("caller"), params.id);
    return jsonWithSchema(
      context,
      deleteWorkspaceMcpServerResponseSchema,
      deleted,
    );
  });

  apiRoute(router, "putWorkspaceMcpBearerToken", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpBearerTokenRequestSchema,
    );
    const saved = await service.putBearerToken(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, saved);
  });

  apiRoute(router, "putWorkspaceMcpServiceAccount", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putMcpServiceAccountRequestSchema,
    );
    const connected = await service.putServiceAccount(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, connected);
  });

  apiRoute(router, "listWorkspaceMcpFolders", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const found = await service.listFolders(context.get("caller"), params.id);
    return jsonWithSchema(context, mcpAccountFoldersSchema, found);
  });

  apiRoute(router, "listWorkspaceMcpFolderChoices", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const { name } = requireQuery(context, mcpFolderChoicesQuerySchema);
    return jsonWithSchema(
      context,
      mcpFolderListSchema,
      await service.folderChoices(context.get("caller"), params.id, name),
    );
  });

  apiRoute(router, "getWorkspaceMcpDefaultFolder", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    return jsonWithSchema(
      context,
      mcpDefaultFolderSchema,
      await service.getDefaultFolder(context.get("caller"), params.id),
    );
  });

  apiRoute(router, "putWorkspaceMcpDefaultFolder", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(context, putMcpDefaultFolderRequestSchema);
    return jsonWithSchema(
      context,
      putMcpDefaultFolderResponseSchema,
      await service.putDefaultFolder(context.get("caller"), params.id, body),
    );
  });

  apiRoute(router, "getWorkspaceMcpImpact", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const impact = await service.getImpact(context.get("caller"), params.id);
    return jsonWithSchema(context, mcpConnectionImpactSchema, impact);
  });

  apiRoute(router, "getWorkspaceMcpServerIcon", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    requireQuery(context, mcpServerIconQuerySchema);
    return outsideImage(
      context,
      await service.readIcon(context.get("caller"), params.id),
    );
  });

  apiRoute(router, "putWorkspaceMcpOAuthClient", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpOAuthClientRequestSchema,
    );
    const saved = await service.putOAuthClient(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, saved);
  });

  apiRoute(router, "startWorkspaceMcpOAuth", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const started = await service.startOAuth(context.get("caller"), params.id);
    return jsonWithSchema(
      context,
      startWorkspaceMcpOAuthResponseSchema,
      started,
    );
  });

  apiRoute(router, "completeWorkspaceMcpOAuth", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      completeWorkspaceMcpOAuthRequestSchema,
    );
    const connected = await service.completeOAuth(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, connected);
  });

  apiRoute(router, "disconnectWorkspaceMcpServer", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const disconnected = await service.disconnect(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(
      context,
      disconnectWorkspaceMcpServerResponseSchema,
      disconnected,
    );
  });

  apiRoute(router, "refreshWorkspaceMcpTools", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const refreshed = await service.refreshTools(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, workspaceMcpServerSchema, refreshed);
  });

  apiRoute(router, "putWorkspaceMcpTools", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpToolsRequestSchema,
    );
    const saved = await service.putTools(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, putWorkspaceMcpToolsResponseSchema, saved);
  });

  apiRoute(router, "putWorkspaceMcpDefaultInstall", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpDefaultInstallRequestSchema,
    );
    const saved = await service.putDefaultInstall(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(
      context,
      putWorkspaceMcpDefaultInstallResponseSchema,
      saved,
    );
  });

  apiRoute(router, "putWorkspaceMcpConnectionLayers", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpConnectionLayersRequestSchema,
    );
    const saved = await service.putConnectionLayers(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(
      context,
      putWorkspaceMcpAcceptedAuthKindsResponseSchema,
      saved,
    );
  });

  apiRoute(router, "putWorkspaceMcpAcceptedAuthKinds", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpAcceptedAuthKindsRequestSchema,
    );
    const saved = await service.putAcceptedAuthKinds(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(
      context,
      putWorkspaceMcpAcceptedAuthKindsResponseSchema,
      saved,
    );
  });
}
