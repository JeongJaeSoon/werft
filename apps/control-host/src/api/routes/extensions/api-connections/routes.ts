import {
  agentApiConnectionParamsSchema,
  apiConnectionParamsSchema,
  createApiConnectionRequestSchema,
  createApiConnectionResponseSchema,
  putApiConnectionKeyRequestSchema,
  putApiConnectionKeyResponseSchema,
  setAgentApiConnectionRequestSchema,
} from "@werft-ai/contracts";
import {
  type ApiConnectionService,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams } from "../../errors.ts";

export function registerApiConnectionRoutes(
  router: ApiRouter,
  service: ApiConnectionService,
) {
  apiRoute(router, "createApiConnection", async (context) => {
    const body = await parseJsonBody(context, createApiConnectionRequestSchema);
    const created = await service.create(context.get("caller"), body);
    return jsonWithSchema(
      context,
      createApiConnectionResponseSchema,
      created,
      201,
    );
  });

  apiRoute(router, "putApiConnectionKey", async (context) => {
    const { id } = requireParams(context, apiConnectionParamsSchema);
    const body = await parseJsonBody(
      context,
      putApiConnectionKeyRequestSchema,
    ).catch((error: unknown) => {
      // Schema diagnostics can include names of unexpected properties.
      if (error instanceof ApiHttpError && error.code === "BAD_REQUEST") {
        throw new SessionServiceError(
          "BAD_REQUEST",
          "Invalid API connection key request",
        );
      }
      throw error;
    });
    const saved = await service.putKey(context.get("caller"), id, body);
    return jsonWithSchema(context, putApiConnectionKeyResponseSchema, saved);
  });

  apiRoute(router, "setAgentApiConnection", async (context) => {
    const { id, agent_id } = requireParams(
      context,
      agentApiConnectionParamsSchema,
    );
    const { enabled } = await parseJsonBody(
      context,
      setAgentApiConnectionRequestSchema,
    );
    const saved = await service.setEnabled(
      context.get("caller"),
      id,
      agent_id,
      enabled,
    );
    return jsonWithSchema(context, setAgentApiConnectionRequestSchema, saved);
  });
}
