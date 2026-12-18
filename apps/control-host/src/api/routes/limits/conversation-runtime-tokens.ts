import {
  conversationRuntimeTokenParamsSchema,
  conversationRuntimeTokensSchema,
  deleteConversationRuntimeTokenResponseSchema,
  revokeConversationRuntimeTokenResponseSchema,
} from "@werft-ai/contracts";
import { type ApiRouter, apiRoute, jsonWithSchema } from "../../app.ts";
import type { ConversationRuntimeTokensAdmin } from "../../conversation-runtime-tokens-admin.ts";
import { requireParams } from "../errors.ts";

export function registerConversationRuntimeTokenRoutes(
  router: ApiRouter,
  admin: ConversationRuntimeTokensAdmin,
) {
  apiRoute(router, "listConversationRuntimeTokens", async (context) =>
    jsonWithSchema(
      context,
      conversationRuntimeTokensSchema,
      await admin.list(context.get("caller")),
    ),
  );

  apiRoute(router, "revokeConversationRuntimeToken", async (context) => {
    const { token_id } = requireParams(
      context,
      conversationRuntimeTokenParamsSchema,
    );
    return jsonWithSchema(
      context,
      revokeConversationRuntimeTokenResponseSchema,
      await admin.revoke(context.get("caller"), token_id),
    );
  });

  apiRoute(router, "deleteConversationRuntimeToken", async (context) => {
    const { token_id } = requireParams(
      context,
      conversationRuntimeTokenParamsSchema,
    );
    return jsonWithSchema(
      context,
      deleteConversationRuntimeTokenResponseSchema,
      await admin.remove(context.get("caller"), token_id),
    );
  });
}
