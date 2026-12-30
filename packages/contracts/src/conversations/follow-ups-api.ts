import { z } from "zod";
import { apiName } from "../domain/api-name.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  receiptIdSchema,
  userIdSchema,
} from "../shared/ids.ts";
import { timestampSchema } from "../shared/index.ts";
import { conversationTurnIdSchema } from "../worker-protocol/conversation-turn.ts";
import {
  FOLLOW_UP_END_REASON_VALUES,
  FOLLOW_UP_STATE_VALUES,
} from "./follow-up-states.ts";

// An agent's follow-ups as the console reads and cancels them. A follow-up's
// note is the agent's own words, kept only while it is open.

export const followUpIdSchema = z.uuid();

/**
 * Which follow-ups a list holds: the open ones (`pending` names them, held
 * ones with the pending), or those ended.
 */
export const FOLLOW_UP_LIST_STATE_VALUES = ["pending", "ended"] as const;

export const followUpItemSchema = z
  .object({
    id: followUpIdSchema,
    state: z.enum(FOLLOW_UP_STATE_VALUES),
    /** Why a `cancelled` or `dropped` one ended, or a `held` one waits; null for any other. */
    end_reason: z
      .enum(FOLLOW_UP_END_REASON_VALUES.map((stored) => apiName(stored)))
      .nullable(),
    due_at: timestampSchema,
    created_at: timestampSchema,
    ended_at: timestampSchema.nullable(),
    /** When it was held; null unless `held`. */
    held_at: timestampSchema.nullable(),
    /**
     * Open, while a person's stop or refusal holds the work of its thread: it
     * starts no turn, and is told with their next message once it is due. Left
     * out otherwise.
     */
    work_stopped: z.literal(true).optional(),
    /** The person who asked first; only a Werft user is named. */
    asked_by: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("user"), user_id: userIdSchema }).strict(),
      z.object({ kind: z.literal("slack_user") }).strict(),
    ]),
    /** Who cancelled it from the console; null for any other end. */
    ended_by_user_id: userIdSchema.nullable(),
    /** The turn that set it, and the turn it woke. */
    armed_turn_id: conversationTurnIdSchema,
    woken_turn_id: conversationTurnIdSchema.nullable(),
    slack_thread: z
      .object({
        team_id: z.string(),
        channel_id: z.string(),
        thread_ts: z.string(),
        url: z.string().url(),
      })
      .strict()
      .nullable(),
    /**
     * Null once it ended, but for one that ended as the stopped work it waited
     * with closed (`work_closed`): what it was to look at.
     */
    note: z.string().nullable(),
    /** Always false: kept for a console older than the server. */
    withheld: z.boolean(),
  })
  .strict();

export const listFollowUpsQuerySchema = paginationQuerySchema.extend({
  state: z
    .enum(FOLLOW_UP_LIST_STATE_VALUES)
    .optional()
    .describe(
      "`pending`: the open follow-ups, `pending` and `held`. `ended`: the rest.",
    ),
});

export const listFollowUpsResponseSchema = pageSchema(followUpItemSchema)
  .extend({
    pending_count: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "The open follow-ups (`pending` and `held`) this reader sees, whatever the page holds.",
      ),
  })
  .strict();

export const followUpParamsSchema = z.object({
  id: agentIdSchema,
  follow_up_id: followUpIdSchema,
});

export const cancelFollowUpResponseSchema = z
  .object({
    follow_up: followUpItemSchema,
    /** Null when it had ended already: nothing changed. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export type FollowUpItem = z.infer<typeof followUpItemSchema>;
export type FollowUpListState = (typeof FOLLOW_UP_LIST_STATE_VALUES)[number];
export type ListFollowUpsQuery = z.infer<typeof listFollowUpsQuerySchema>;
export type ListFollowUpsResponse = z.infer<typeof listFollowUpsResponseSchema>;
export type CancelFollowUpResponse = z.infer<
  typeof cancelFollowUpResponseSchema
>;
