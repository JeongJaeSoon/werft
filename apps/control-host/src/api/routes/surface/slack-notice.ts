import {
  agentIdParamsSchema,
  getSlackNoticeResponseSchema,
  setConversationRolloutRequestSchema,
} from "@werft-ai/contracts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import type { SlackNoticeService } from "../../slack-notice-service.ts";
import { requireParams } from "../errors.ts";

export function registerSlackNoticeRoutes(
  router: ApiRouter,
  notices: Pick<SlackNoticeService, "read" | "setRollout">,
) {
  apiRoute(router, "getSlackNotice", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const read = await notices.read(context.get("caller"), params.id);
    return jsonWithSchema(context, getSlackNoticeResponseSchema, read);
  });

  apiRoute(router, "setConversationRollout", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const body = await parseJsonBody(
      context,
      setConversationRolloutRequestSchema,
    );
    const set = await notices.setRollout(
      context.get("caller"),
      params.id,
      body,
    );
    return jsonWithSchema(context, getSlackNoticeResponseSchema, set);
  });
}
