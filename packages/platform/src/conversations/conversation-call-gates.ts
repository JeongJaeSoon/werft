import { randomUUID } from "node:crypto";
import { conversationCallIdSchema } from "@werft-ai/contracts";
import type { MeteredCalls } from "../limits/index.ts";
import {
  CONVERSATION_CALL_TOKEN_PREFIX,
  CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
  hashConversationCallToken,
} from "./conversation-calls.ts";
import type { ConversationCallStore } from "./ports/conversation-call-store.ts";

/**
 * A conversation's provider calls as the metered calls the worker gateway
 * grants: a one-call token was reserved when it was issued, and is bound to
 * the exchange that first presents it; a turn's permit reserves each call
 * as the proxy asks for it.
 */
export function conversationCallGates(
  store: ConversationCallStore,
): MeteredCalls {
  return {
    gates: [
      {
        prefix: CONVERSATION_CALL_TOKEN_PREFIX,
        peek: (token) =>
          store.peekAuthorize({ tokenHash: hashConversationCallToken(token) }),
        authorize: ({ token, exchangeId }) =>
          store.authorizeAtomic({
            tokenHash: hashConversationCallToken(token),
            exchangeId,
          }),
      },
      {
        prefix: CONVERSATION_TURN_PERMIT_TOKEN_PREFIX,
        peek: (token) =>
          store.peekTurnCall({ tokenHash: hashConversationCallToken(token) }),
        async authorize({ token, exchangeId, reserveFor }) {
          const result = await store.authorizeTurnCallAtomic({
            tokenHash: hashConversationCallToken(token),
            exchangeId,
            callId: conversationCallIdSchema.parse(randomUUID()),
            reserveFor,
          });
          switch (result.outcome) {
            case "ok":
            case "unavailable":
            case "invalid_token":
              return result;
            case "turn_limited":
              return { outcome: "count_limited", permitId: result.turnId };
            case "refused":
            case "concurrency_limited": {
              const { turnId, ...refused } = result;
              return { ...refused, permitId: turnId };
            }
          }
        },
      },
    ],
    settle({ callId, ...report }) {
      const id = conversationCallIdSchema.safeParse(callId);
      return id.success
        ? store.settleAtomic({ ...report, callId: id.data })
        : Promise.resolve({ outcome: "unknown_call" });
    },
  };
}
