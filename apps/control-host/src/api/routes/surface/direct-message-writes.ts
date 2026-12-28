import {
  agentIdParamsSchema,
  dmMessageParamsSchema,
  dmTaskDraftParamsSchema,
  moveDmMessageRequestSchema,
  moveDmMessageResponseSchema,
  postDmMessageRequestSchema,
  postDmMessageResponseSchema,
  resendDmMirrorResponseSchema,
  startDmTaskDraftRequestSchema,
  startDmTaskDraftResponseSchema,
} from "@werft-ai/contracts";
import type { DirectMessageWriteService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requestTimeZone, requireParams } from "../errors.ts";

export function registerDirectMessageWriteRoutes(
  router: ApiRouter,
  service: DirectMessageWriteService,
) {
  apiRoute(router, "moveDmMessage", async (context) => {
    const params = requireParams(context, dmMessageParamsSchema);
    const moved = await service.move(
      context.get("caller"),
      params.id,
      params.message_id,
      () => parseJsonBody(context, moveDmMessageRequestSchema),
    );
    return jsonWithSchema(context, moveDmMessageResponseSchema, moved);
  });

  apiRoute(router, "postDmMessage", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const posted = await service.post(
      context.get("caller"),
      params.id,
      () => parseJsonBody(context, postDmMessageRequestSchema),
      requestTimeZone(context).timeZone,
    );
    return jsonWithSchema(context, postDmMessageResponseSchema, posted, 201);
  });

  apiRoute(router, "resendDmMirror", async (context) => {
    const params = requireParams(context, dmMessageParamsSchema);
    const resent = await service.resendMirror(
      context.get("caller"),
      params.id,
      params.message_id,
    );
    return jsonWithSchema(context, resendDmMirrorResponseSchema, resent, 202);
  });

  apiRoute(router, "startDmTaskDraft", async (context) => {
    const params = requireParams(context, dmTaskDraftParamsSchema);
    const started = await service.startTaskDraft(
      context.get("caller"),
      params.id,
      params.turn_id,
      () => parseJsonBody(context, startDmTaskDraftRequestSchema),
    );
    return jsonWithSchema(
      context,
      startDmTaskDraftResponseSchema,
      started,
      202,
    );
  });
}
