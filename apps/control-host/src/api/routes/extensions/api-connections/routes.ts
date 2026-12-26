import {
  agentApiConnectionParamsSchema,
  agentIdParamsSchema,
  apiConnectionParamsSchema,
  createApiConnectionRequestSchema,
  createApiConnectionResponseSchema,
  deleteApiConnectionResponseSchema,
  listAgentApiConnectionsResponseSchema,
  listApiConnectionsResponseSchema,
  putApiConnectionKeyRequestSchema,
  putApiConnectionKeyResponseSchema,
  updateApiConnectionRequestSchema,
  updateApiConnectionResponseSchema,
} from "@werft-ai/contracts";
import {
  type ApiConnectionService,
  SessionServiceError,
} from "@werft-ai/platform";
import type { Context } from "hono";
import type { z } from "zod";
import {
  ApiHttpError,
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../../app.ts";
import { requireParams } from "../../errors.ts";

/** The body of a request that may hold a key. */
const parseKeyed = <Schema extends z.ZodType>(
  context: Context,
  schema: Schema,
) =>
  parseJsonBody(context, schema).catch((error: unknown) => {
    // Schema diagnostics can include names of unexpected properties.
    if (error instanceof ApiHttpError && error.code === "BAD_REQUEST") {
      throw new SessionServiceError(
        "BAD_REQUEST",
        "Invalid API connection request",
      );
    }
    throw error;
  });

export function registerApiConnectionRoutes(
  router: ApiRouter,
  service: ApiConnectionService,
) {
  apiRoute(router, "listApiConnections", async (context) =>
    jsonWithSchema(
      context,
      listApiConnectionsResponseSchema,
      await service.list(context.get("caller")),
    ),
  );

  apiRoute(router, "createApiConnection", async (context) => {
    const body = await parseKeyed(context, createApiConnectionRequestSchema);
    const created = await service.create(context.get("caller"), null, body);
    return jsonWithSchema(
      context,
      createApiConnectionResponseSchema,
      created,
      201,
    );
  });

  apiRoute(router, "putApiConnectionKey", async (context) => {
    const { id } = requireParams(context, apiConnectionParamsSchema);
    const body = await parseKeyed(context, putApiConnectionKeyRequestSchema);
    const saved = await service.putKey(context.get("caller"), null, id, body);
    return jsonWithSchema(context, putApiConnectionKeyResponseSchema, saved);
  });

  apiRoute(router, "updateApiConnection", async (context) => {
    const { id } = requireParams(context, apiConnectionParamsSchema);
    const body = await parseJsonBody(context, updateApiConnectionRequestSchema);
    const updated = await service.update(context.get("caller"), id, body);
    return jsonWithSchema(context, updateApiConnectionResponseSchema, updated);
  });

  apiRoute(router, "deleteApiConnection", async (context) => {
    const { id } = requireParams(context, apiConnectionParamsSchema);
    const removed = await service.remove(context.get("caller"), null, id);
    return jsonWithSchema(context, deleteApiConnectionResponseSchema, removed);
  });

  apiRoute(router, "listAgentApiConnections", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    return jsonWithSchema(
      context,
      listAgentApiConnectionsResponseSchema,
      await service.listForAgent(context.get("caller"), id),
    );
  });

  apiRoute(router, "createAgentApiConnection", async (context) => {
    const { id } = requireParams(context, agentIdParamsSchema);
    const body = await parseKeyed(context, createApiConnectionRequestSchema);
    const created = await service.create(context.get("caller"), id, body);
    return jsonWithSchema(
      context,
      createApiConnectionResponseSchema,
      created,
      201,
    );
  });

  apiRoute(router, "putAgentApiConnectionKey", async (context) => {
    const { id, connection_id } = requireParams(
      context,
      agentApiConnectionParamsSchema,
    );
    const body = await parseKeyed(context, putApiConnectionKeyRequestSchema);
    const saved = await service.putKey(
      context.get("caller"),
      id,
      connection_id,
      body,
    );
    return jsonWithSchema(context, putApiConnectionKeyResponseSchema, saved);
  });

  apiRoute(router, "deleteAgentApiConnection", async (context) => {
    const { id, connection_id } = requireParams(
      context,
      agentApiConnectionParamsSchema,
    );
    const removed = await service.remove(
      context.get("caller"),
      id,
      connection_id,
    );
    return jsonWithSchema(context, deleteApiConnectionResponseSchema, removed);
  });
}
