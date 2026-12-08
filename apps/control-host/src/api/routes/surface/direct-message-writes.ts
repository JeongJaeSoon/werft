import {
  agentIdParamsSchema,
  dmMessageParamsSchema,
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
import { mapped, requireParams } from "../errors.ts";

export function registerDirectMessageWriteRoutes(
  router: ApiRouter,
  service: Pick<DirectMessageWriteService, "post" | "resendMirror">,
) {
  apiRoute(router, "postDmMessage", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const posted = await mapped(() =>
      service.post(context.get("caller"), params.id, () =>
        parseJsonBody(context, postDmMessageRequestSchema),
      ),
    );
    return jsonWithSchema(context, postDmMessageResponseSchema, posted, 201);
  });

  apiRoute(router, "resendDmMirror", async (context) => {
    const params = requireParams(context, dmMessageParamsSchema);
    const resent = await mapped(() =>
      service.resendMirror(context.get("caller"), params.id, params.message_id),
    );
    return jsonWithSchema(context, resendDmMirrorResponseSchema, resent, 202);
  });
}
