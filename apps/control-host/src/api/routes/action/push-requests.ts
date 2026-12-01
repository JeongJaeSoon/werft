import {
  createPushRequestRequestSchema,
  listPushRequestsResponseSchema,
  pushRequestParamsSchema,
  pushRequestSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { PushRequestService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  actorOf,
  mapped,
  requireIdempotencyKey,
  requireParams,
} from "../errors.ts";

export function registerPushRequestRoutes(
  router: ApiRouter,
  service: PushRequestService,
) {
  apiRoute(router, "createPushRequest", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const key = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, createPushRequestRequestSchema);
    const created = await mapped(() =>
      service.create(actorOf(context), params.id, {
        idempotencyKey: key,
        body,
      }),
    );
    return jsonWithSchema(context, pushRequestSchema, created, 201);
  });

  apiRoute(router, "listPushRequests", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const page = await mapped(() => service.list(actorOf(context), params.id));
    return jsonWithSchema(context, listPushRequestsResponseSchema, page);
  });

  apiRoute(router, "getPushRequest", async (context) => {
    const params = requireParams(context, pushRequestParamsSchema);
    const request = await mapped(() =>
      service.get(actorOf(context), params.id, params.push_request_id),
    );
    return jsonWithSchema(context, pushRequestSchema, request);
  });
}
