import { z } from "zod";
import {
  agentIdSchema,
  receiptIdSchema,
  timestampSchema,
} from "../shared/index.ts";

export const CONVERSATION_RUNTIME_TOKEN_ORIGIN_VALUES = [
  "enrolled",
  "env",
] as const;
export const CONVERSATION_RUNTIME_ENROLLED_VIA_VALUES = [
  "kubernetes",
  "socket",
] as const;
/**
 * Why a token was taken back: its seat enrolled again, its runtime left, an
 * operator revoked it, or another process than the one it was given to used
 * it.
 */
export const CONVERSATION_RUNTIME_REVOKE_REASON_VALUES = [
  "reenrolled",
  "left",
  "operator",
  "misuse",
] as const;

/** One conversation runtime's bearer as the server tells it: never its text, nor its hash. */
export const conversationRuntimeTokenSchema = z
  .object({
    id: z.uuid(),
    /** The Pod's name, the container's hostname, or `default` for an env token. */
    seat: z.string().min(1),
    origin: z.enum(CONVERSATION_RUNTIME_TOKEN_ORIGIN_VALUES),
    enrolled_via: z.enum(CONVERSATION_RUNTIME_ENROLLED_VIA_VALUES).nullable(),
    pod_uid: z.uuid().nullable(),
    /** The process the token was given to; null for an env token. */
    runtime_id: z.uuid().nullable(),
    created_at: timestampSchema,
    first_used_at: timestampSchema.nullable(),
    /** What its runtime last said it runs at once, and when. */
    turns_at_once: z.number().int().min(1).nullable(),
    reported_at: timestampSchema.nullable(),
    revoked_at: timestampSchema.nullable(),
    /** Null on a live token, and on an env token no operator took back. */
    revoke_reason: z.enum(CONVERSATION_RUNTIME_REVOKE_REASON_VALUES).nullable(),
    /** Turns it holds now. */
    held_turns: z.number().int().min(0),
    /** Whether it is there now, by the rule the unanswered notice goes by. */
    responding: z.boolean(),
  })
  .strict();
export type ConversationRuntimeTokenView = z.infer<
  typeof conversationRuntimeTokenSchema
>;

/** The workspace's agents nobody can answer for: no response server is there. */
export const unansweredAgentsSchema = z
  .object({
    /** When a response server last asked for a turn; null when none ever did. */
    since: timestampSchema.nullable(),
    agents: z
      .array(z.object({ id: agentIdSchema, name: z.string() }).strict())
      .min(1),
  })
  .strict();
export type UnansweredAgents = z.infer<typeof unansweredAgentsSchema>;

/**
 * Every token not taken back, and those taken back whose runtime did not end
 * as it should have: live ones first, then the newest.
 */
export const conversationRuntimeTokensSchema = z
  .object({
    tokens: z.array(conversationRuntimeTokenSchema),
    /** Only once no server is there and none has asked for two minutes. */
    unanswered: unansweredAgentsSchema.optional(),
  })
  .strict();
export type ConversationRuntimeTokens = z.infer<
  typeof conversationRuntimeTokensSchema
>;

/** The path of one token: its id, never the token. */
export const conversationRuntimeTokenParamsSchema = z
  .object({ token_id: z.uuid() })
  .strict();

export const revokeConversationRuntimeTokenResponseSchema = z
  .object({
    token: conversationRuntimeTokenSchema,
    /** The turns it held, ended as `lease_expired`. */
    ended_turn_ids: z.array(z.uuid()),
    receipt_id: receiptIdSchema,
  })
  .strict();
export type RevokeConversationRuntimeTokenResponse = z.infer<
  typeof revokeConversationRuntimeTokenResponseSchema
>;

/** A revoked token forgotten: only one taken back, holding no turn, goes. */
export const deleteConversationRuntimeTokenResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();
export type DeleteConversationRuntimeTokenResponse = z.infer<
  typeof deleteConversationRuntimeTokenResponseSchema
>;
