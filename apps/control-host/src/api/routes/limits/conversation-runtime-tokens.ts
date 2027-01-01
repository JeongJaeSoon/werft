import type { ApiRouter } from "../../app.ts";
import type { ConversationRuntimeTokensAdmin } from "../../conversation-runtime-tokens-admin.ts";
import { conversationRuntimeTokensApi } from "../../definitions/limits/conversation-runtime-tokens.ts";
import { serve } from "../../serve.ts";

export function registerConversationRuntimeTokenRoutes(
  router: ApiRouter,
  admin: ConversationRuntimeTokensAdmin,
) {
  serve(router, conversationRuntimeTokensApi, {
    listConversationRuntimeTokens: ({ caller }) => admin.list(caller),
    revokeConversationRuntimeToken: ({ caller, params }) =>
      admin.revoke(caller, params.token_id),
    deleteConversationRuntimeToken: ({ caller, params }) =>
      admin.remove(caller, params.token_id),
  });
}
