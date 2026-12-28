import {
  agentIdParamsSchema,
  dmMessageParamsSchema,
  moveDmMessageRequestSchema,
  moveDmMessageResponseSchema,
  postDmMessageRequestSchema,
  postDmMessageResponseSchema,
  resendDmMirrorResponseSchema,
} from "@werft-ai/contracts";
import type { DirectMessageWriteService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";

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
    const posted = await service.post(context.get("caller"), params.id, () =>
      parseJsonBody(context, postDmMessageRequestSchema),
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
}
