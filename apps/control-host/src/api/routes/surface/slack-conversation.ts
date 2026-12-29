import {
  agentIdParamsSchema,
  getSlackConversationResponseSchema,
  setConversationRolloutRequestSchema,
} from "@werft-ai/contracts";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams } from "../errors.ts";
import type { ConversationRolloutAdmin } from "./conversation-rollout-admin.ts";

export function registerSlackConversationRoutes(
  router: ApiRouter,
  rollouts: Pick<ConversationRolloutAdmin, "read" | "setRollout">,
) {
  // The second pair is the old `/slack/notice` address of the same routes.
  for (const [read, setRollout] of [
    ["getSlackConversation", "setSlackConversationRollout"],
    ["getSlackNotice", "setConversationRollout"],
  ] as const) {
    apiRoute(router, read, async (context) => {
      const params = requireParams(context, agentIdParamsSchema);
      return jsonWithSchema(
        context,
        getSlackConversationResponseSchema,
        await rollouts.read(context.get("caller"), params.id),
      );
    });

    apiRoute(router, setRollout, async (context) => {
      const params = requireParams(context, agentIdParamsSchema);
      const body = await parseJsonBody(
        context,
        setConversationRolloutRequestSchema,
      );
      return jsonWithSchema(
        context,
        getSlackConversationResponseSchema,
        await rollouts.setRollout(context.get("caller"), params.id, body),
      );
    });
  }
}
