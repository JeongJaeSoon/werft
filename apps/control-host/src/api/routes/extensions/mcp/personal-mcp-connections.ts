import {
  completeWorkspaceMcpOAuthRequestSchema,
  disconnectPersonalMcpConnectionResponseSchema,
  personalMcpConnectionListSchema,
  personalMcpConnectionSchema,
  putWorkspaceMcpBearerTokenRequestSchema,
  startWorkspaceMcpOAuthResponseSchema,
  turnOnPersonalMcpToolsRequestSchema,
  workspaceMcpServerParamsSchema,
} from "@werft-ai/contracts";
import type { WorkspaceMcpService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams } from "../../errors.ts";

/** The signed-in person's own connections to the workspace's MCP servers. */
export function registerPersonalMcpConnectionRoutes(
  router: ApiRouter,
  service: WorkspaceMcpService,
) {
  apiRoute(router, "listPersonalMcpConnections", async (context) => {
    const listed = await service.listPersonal(context.get("caller"));
    return jsonWithSchema(context, personalMcpConnectionListSchema, listed);
  });

  apiRoute(router, "putPersonalMcpBearerToken", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      putWorkspaceMcpBearerTokenRequestSchema,
    );
    const saved = await service.putPersonalBearerToken(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, personalMcpConnectionSchema, saved);
  });

  apiRoute(router, "startPersonalMcpOAuth", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const started = await service.startPersonalOAuth(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(
      context,
      startWorkspaceMcpOAuthResponseSchema,
      started,
    );
  });

  apiRoute(router, "completePersonalMcpOAuth", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      completeWorkspaceMcpOAuthRequestSchema,
    );
    const connected = await service.completePersonalOAuth(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, personalMcpConnectionSchema, connected);
  });

  apiRoute(router, "refreshPersonalMcpTools", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const refreshed = await service.refreshPersonalTools(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(context, personalMcpConnectionSchema, refreshed);
  });

  apiRoute(router, "turnOnPersonalMcpTools", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const body = await parseJsonBody(
      context,
      turnOnPersonalMcpToolsRequestSchema,
    );
    const saved = await service.turnOnPersonalTools(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, personalMcpConnectionSchema, saved);
  });

  apiRoute(router, "disconnectPersonalMcpConnection", async (context) => {
    const params = requireParams(context, workspaceMcpServerParamsSchema);
    const disconnected = await service.disconnectPersonal(
      context.get("caller"),
      params.id,
    );
    return jsonWithSchema(
      context,
      disconnectPersonalMcpConnectionResponseSchema,
      disconnected,
    );
  });
}
