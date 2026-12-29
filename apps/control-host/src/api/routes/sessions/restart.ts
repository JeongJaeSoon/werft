import {
  restartSessionQuerySchema,
  restartSessionResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  createSessionStop,
  type InterruptService,
  SessionServiceError,
  type SessionStops,
} from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import {
  mapped,
  requireIdempotencyKey,
  requireParams,
  requireQuery,
} from "../errors.ts";

/**
 * `POST /v1/sessions/{id}/restart`: the stop a thread's `!restart` makes, for
 * the web and the API. The same service, over the same stops and interrupts.
 */
export function registerRestartRoutes(
  router: ApiRouter,
  authorization: AuthorizationPolicy,
  stops: SessionStops,
  interrupts: Pick<InterruptService, "interrupt">,
) {
  const service = createSessionStop({ authorization, stops, interrupts });
  apiRoute(router, "restartSession", async (context) => {
    const params = requireParams(context, sessionIdParamsSchema);
    const query = requireQuery(context, restartSessionQuerySchema);
    const idempotencyKey = requireIdempotencyKey(context);
    const restarted = await mapped(async () => {
      const result = await service.restart(context.get("caller"), params.id, {
        idempotencyKey,
        refusals: "thrown",
        ...(query.discard_unsaved === "true"
          ? { discardUnsaved: true as const }
          : {}),
      });
      switch (result.outcome) {
        case "restarted":
          return result;
        case "closed":
          throw new SessionServiceError(
            "SESSION_CLOSED",
            "The session is closed; nothing reopens it",
          );
        case "recovery_required":
          throw new SessionServiceError(
            "RECOVERY_REQUIRED",
            "The session waits on a recovery decision, or is stopped with nothing to resume from; start_fresh is the way on",
          );
        // Never answered with `refusals: "thrown"`: the policy's error is.
        case "not_permitted":
        case "view_only":
        case "restricted":
          throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
    });
    return jsonWithSchema(
      context,
      restartSessionResponseSchema,
      {
        interrupted: restarted.interrupted,
        cancelled_turn_count: restarted.cancelled,
        closed: restarted.closed,
      },
      200,
    );
  });
}
