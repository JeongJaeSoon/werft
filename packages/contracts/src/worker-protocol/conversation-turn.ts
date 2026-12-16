import { z } from "zod";

// Apart from conversation-runtime.ts, so an API contract naming a turn does
// not load the worker protocol into a browser bundle (packages/core).

export const conversationTurnIdSchema = z.uuid().brand<"ConversationTurnId">();
export type ConversationTurnId = z.infer<typeof conversationTurnIdSchema>;
export const CONVERSATION_TURN_TEXT_MAX = 16_000;
