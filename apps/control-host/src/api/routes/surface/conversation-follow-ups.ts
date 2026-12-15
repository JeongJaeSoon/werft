import { agentIdParamsSchema } from "@werft-ai/contracts";
import {
  cancelFollowUpResponseSchema,
  followUpParamsSchema,
  listFollowUpsQuerySchema,
  listFollowUpsResponseSchema,
} from "@werft-ai/contracts/follow-ups-api";
import type { ConversationFollowUpService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerConversationFollowUpRoutes(
  router: ApiRouter,
  service: Pick<ConversationFollowUpService, "list" | "cancel">,
) {
  apiRoute(router, "listAgentFollowUps", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listFollowUpsQuerySchema);
    const page = await service.list(context.get("caller"), params.id, query);
    return jsonWithSchema(context, listFollowUpsResponseSchema, page);
  });

  apiRoute(router, "cancelAgentFollowUp", async (context) => {
    const params = requireParams(context, followUpParamsSchema);
    const cancelled = await service.cancel(
      context.get("caller"),
      params.id,
      params.follow_up_id,
    );
    return jsonWithSchema(context, cancelFollowUpResponseSchema, cancelled);
  });
}
