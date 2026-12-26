import {
  agentIdParamsSchema,
  auditedConversationParamsSchema,
  conversationAuditReadRequestSchema,
  conversationAuditReadResponseSchema,
  conversationTurnParamsSchema,
  listConversationTurnsQuerySchema,
  listConversationTurnsResponseSchema,
  readConversationTurnResponseSchema,
} from "@werft-ai/contracts";
import type { ConversationTurnListService } from "@werft-ai/platform";
import {
  type ApiRouter,
  apiRoute,
  jsonWithSchema,
  parseJsonBody,
} from "../../app.ts";
import { requireParams, requireQuery } from "../errors.ts";

export function registerConversationTurnRoutes(
  router: ApiRouter,
  service: Pick<
    ConversationTurnListService,
    "listConversationTurns" | "readConversationTurn" | "auditReadConversation"
  >,
) {
  apiRoute(router, "auditReadConversation", async (context) => {
    const params = requireParams(context, auditedConversationParamsSchema);
    const body = await parseJsonBody(
      context,
      conversationAuditReadRequestSchema,
    );
    const read = await service.auditReadConversation(
      context.get("caller"),
      params.conversation_id,
      body,
    );
    return jsonWithSchema(context, conversationAuditReadResponseSchema, read);
  });

  apiRoute(router, "listConversationTurns", async (context) => {
    const params = requireParams(context, agentIdParamsSchema);
    const query = requireQuery(context, listConversationTurnsQuerySchema);
    const page = await service.listConversationTurns(
      context.get("caller"),
      params.id,
      query,
    );
    return jsonWithSchema(context, listConversationTurnsResponseSchema, page);
  });

  apiRoute(router, "readConversationTurn", async (context) => {
    const params = requireParams(context, conversationTurnParamsSchema);
    const turn = await service.readConversationTurn(
      context.get("caller"),
      params.id,
      params.turn_id,
    );
    return jsonWithSchema(context, readConversationTurnResponseSchema, turn);
  });
}
