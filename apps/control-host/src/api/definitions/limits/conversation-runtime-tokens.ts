import {
  conversationRuntimeTokenParamsSchema,
  conversationRuntimeTokensSchema,
  deleteConversationRuntimeTokenResponseSchema,
  revokeConversationRuntimeTokenResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { SETTINGS_MANAGERS } from "../shared.ts";

const EXAMPLE_CONVERSATION_RUNTIME_TOKEN = {
  id: "0d3f6b1a-52c7-4e0a-9b8e-7a1f4c2d9e60",
  seat: "werft-conversation-runtime-7c9d8b6f5-x2k4q",
  origin: "enrolled",
  enrolled_via: "kubernetes",
  pod_uid: "3a7e1c94-6b2d-4f08-8e5a-1d9c0b7f2a36",
  runtime_id: "c41b7e02-9f5a-4d3c-b6e8-0a2f1d7c5e94",
  created_at: "2026-12-16T09:00:00.000Z",
  first_used_at: "2026-12-16T09:00:01.000Z",
  turns_at_once: 8,
  reported_at: "2026-12-16T09:04:40.000Z",
  revoked_at: null,
  revoke_reason: null,
  held_turns: 1,
  responding: true,
} as const;

const CONVERSATION_RUNTIME_TOKENS_TOKEN_ID_PARAMETER =
  "The token's id, from the list. Not the token.";

export const conversationRuntimeTokensApi = defineApi({
  listConversationRuntimeTokens: {
    method: "get",
    path: "/v1/conversation-runtime-tokens",
    tag: "Installation settings",
    summary: "The conversation runtimes' tokens",
    description: `${SETTINGS_MANAGERS} One row per token a conversation runtime was given, live ones first, then the newest. Every token that was not taken back is listed, one whose runtime stopped without saying so included (\`responding\` is false). One taken back because its runtime left or its own seat enrolled again is left out once it holds no turn. A runtime gets its token by enrolling when it starts: \`seat\` is its Pod's name (\`enrolled_via: kubernetes\`) or its container's hostname (\`socket\`), and \`default\` for a token read from the API's environment (\`origin: env\`). \`reported_at\` is when its runtime last asked for a turn or beat for one. A token's text and its hash are never returned. \`unanswered\` is there only once no runtime is there, none has asked for two minutes (one that stopped without saying so counts as there for 200 seconds after it last asked, so it shows about 3 minutes 20 seconds after), and the workspace has an agent whose conversation switch is \`on\`: those agents' ids and names, and \`since\`, when a runtime last asked (null when none ever did).`,
    auth: "session",
    success: {
      status: 200,
      schema: conversationRuntimeTokensSchema,
      description:
        "Every token not taken back, and those taken back whose runtime did not end as it should have.",
      example: { tokens: [EXAMPLE_CONVERSATION_RUNTIME_TOKEN] },
    },
    errors: [401, 403, 503],
  },
  revokeConversationRuntimeToken: {
    method: "post",
    path: "/v1/conversation-runtime-tokens/{token_id}/revoke",
    params: conversationRuntimeTokenParamsSchema,
    parameters: { token_id: CONVERSATION_RUNTIME_TOKENS_TOKEN_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Take a conversation runtime's token back",
    description: `${SETTINGS_MANAGERS} In one transaction the token stops opening anything, the turns it holds end as \`lease_expired\` (a called turn is tried again) and a \`revoke_conversation_runtime_token\` receipt is written. Its runtime is refused from then on and goes down; the same Pod, or the same hostname, enrols no more, so a new Pod or container has to take its place. A token that is not live, or unknown, answers 404.`,
    auth: "session",
    success: {
      status: 200,
      schema: revokeConversationRuntimeTokenResponseSchema,
      description: "The token as it is now and the turns that ended with it.",
      example: {
        token: {
          ...EXAMPLE_CONVERSATION_RUNTIME_TOKEN,
          revoked_at: "2026-12-16T09:05:00.000Z",
          revoke_reason: "operator",
          held_turns: 0,
          responding: false,
        },
        ended_turn_ids: ["5f0c3a52-0a43-4b62-9d0e-2c1b8a7e6f11"],
        receipt_id: "9b6d2f0e-7a1c-4e55-8f3a-6c2d1e0b4a97",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  deleteConversationRuntimeToken: {
    method: "delete",
    path: "/v1/conversation-runtime-tokens/{token_id}",
    params: conversationRuntimeTokenParamsSchema,
    parameters: { token_id: CONVERSATION_RUNTIME_TOKENS_TOKEN_ID_PARAMETER },
    tag: "Installation settings",
    summary: "Forget a conversation runtime's token that was taken back",
    description: `${SETTINGS_MANAGERS} Removes the row of a token that is no longer live, such as one a dead node left behind, and writes a \`delete_conversation_runtime_token\` receipt. 409 \`REQUEST_STALE\` with \`details.reason_code\`: \`runtime_token_live\`, the token has to be revoked first; \`runtime_token_holds_turns\`, a turn leased under it has not ended yet. Forgetting a token an operator revoked also forgets that its Pod or hostname may not enrol.`,
    auth: "session",
    success: {
      status: 200,
      schema: deleteConversationRuntimeTokenResponseSchema,
      description: "The receipt of the removal.",
      example: { receipt_id: "9b6d2f0e-7a1c-4e55-8f3a-6c2d1e0b4a97" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["REQUEST_STALE"] },
    idempotent: false,
  },
});
