import {
  carrySessionRequestSchema,
  createSessionResponseSchema,
  listCarriedTurnsResponseSchema,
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

export function registerSessionCarryRoutes(
  router: ApiRouter,
  service: Pick<
    SessionService,
    "carrySession" | "listCarriedTurns" | "previewCarry"
  >,
) {
  apiRoute(router, "previewSessionCarry", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const carried = await mapped(() =>
      service.previewCarry(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, listCarriedTurnsResponseSchema, carried);
  });

  apiRoute(router, "carrySession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const idempotencyKey = requireIdempotencyKey(context);
    const body = await parseJsonBody(context, carrySessionRequestSchema);
    const created = await mapped(() =>
      service.carrySession(context.get("caller"), params.id, {
        idempotencyKey,
        body,
        ...requestTraceContext(),
        ...requestTimeZone(context),
      }),
    );
    return jsonWithSchema(context, createSessionResponseSchema, created, 201);
  });

  apiRoute(router, "listCarriedTurns", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const carried = await mapped(() =>
      service.listCarriedTurns(context.get("caller"), params.id),
    );
    return jsonWithSchema(context, listCarriedTurnsResponseSchema, carried);
  });
}
