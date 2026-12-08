import {
  agentIdParamsSchema,
  conversationTurnParamsSchema,
  listConversationTurnsQuerySchema,
  listConversationTurnsResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import type { ConversationTurnListService } from "@werft-ai/platform";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import { mapped, requireParams, requireQuery } from "../errors.ts";

export function registerConversationTurnRoutes(
  router: ApiRouter,
  service: Pick<
    ConversationTurnListService,
    "listConversationTurns" | "readConversationTurn"
  >,
) {
  apiRoute(router, "listConversationTurns", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listConversationTurnsQuerySchema);
    const page = await mapped(() =>
      service.listConversationTurns(context.get("caller"), params.id, query),
    );
    return jsonWithSchema(context, listConversationTurnsResponseSchema, page);
  });

  apiRoute(router, "readConversationTurn", async (context) => {
    const params = requireParams(context, conversationTurnParamsSchema);
    const turn = await mapped(() =>
      service.readConversationTurn(
        context.get("caller"),
        params.id,
        params.turn_id,
      ),
    );
    return jsonWithSchema(context, readConversationTurnResponseSchema, turn);
  });
}
