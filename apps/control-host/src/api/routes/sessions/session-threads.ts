import {
  continueSessionRequestSchema,
  continueSessionResponseSchema,
  readSessionConversationResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import type { SessionService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import {
  mapped,
  requestTimeZone,
  requireIdempotencyKey,
  requireParams,
} from "../errors.ts";
import { requestTraceContext } from "./trace-context.ts";

export function registerSessionThreadRoutes(
  router: ApiRouter,
  service: Pick<SessionService, "continueThread" | "readConversation">,
) {
  apiRoute(router, "readSessionConversation", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const read = await mapped(() =>
      service.readConversation(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, readSessionConversationResponseSchema, read);
  });

  apiRoute(router, "continueSession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const idempotencyKey = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, continueSessionRequestSchema);
    const taken = await mapped(() =>
      service.continueThread(context.get("caller"), params.id, {
        idempotencyKey,
        body,
        ...requestTraceContext(),
        ...requestTimeZone(context),
      }),
    );
    return jsonWithSchema(context, continueSessionResponseSchema, taken, 201);
  });
}
