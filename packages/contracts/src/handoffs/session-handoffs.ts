import { z } from "zod";
import { sessionStatusSchema } from "../api/session.ts";
import { costUsdSchema } from "../domain/cost.ts";
import {
  agentIdSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import {
  HANDOFF_END_REASON_VALUES,
  HANDOFF_MESSAGE_KIND_VALUES,
  HANDOFF_STATE_VALUES,
  handoffIdSchema,
} from "./handoff-words.ts";

// The work of a session that agents handed each other, as one viewer reads it.

export const handoffMessageViewSchema = z.object({
  id: z.guid(),
  kind: z.enum(HANDOFF_MESSAGE_KIND_VALUES),
  text: z.string().nullable(),
  created_at: timestampSchema,
});
export type HandoffMessageView = z.infer<typeof handoffMessageViewSchema>;

/** One of the two agents: neither id nor name of one the viewer is not told of. */
const handoffAgentSchema = z.object({
  agent_id: agentIdSchema.nullable(),
  name: z.string().nullable(),
  agent_hidden: z.literal(true).optional(),
});

export const handoffViewSchema = z.object({
  id: handoffIdSchema,
  state: z.enum(HANDOFF_STATE_VALUES),
  end_reason: z.enum(HANDOFF_END_REASON_VALUES).nullable(),
  readable: z.boolean(),
  title: z.string().min(1).nullable(),
  giver: handoffAgentSchema.extend({
    session_id: sessionIdSchema.nullable(),
    session_title: z.string().min(1).nullable(),
    turn_id: turnIdSchema.nullable(),
  }),
  receiver: handoffAgentSchema.extend({
    session: z
      .object({
        id: sessionIdSchema,
        status: sessionStatusSchema,
        cost_usd: costUsdSchema.nullable(),
      })
      .nullable(),
  }),
  created_at: timestampSchema,
  ended_at: timestampSchema.nullable(),
  /** Its session waits for a person; not for what, whoever reads this. */
  waits_for_person: z.literal(true).optional(),
  /** The giver's own work, split off: whether it waits for its turn to start. */
  piece: z.object({ queued: z.boolean() }).optional(),
  message_count: z.number().int().nonnegative(),
  messages: z.array(handoffMessageViewSchema).nullable(),
});
export type HandoffView = z.infer<typeof handoffViewSchema>;

export const listSessionHandoffsResponseSchema = z.object({
  session_id: sessionIdSchema,
  received: handoffViewSchema.nullable(),
  given: z.array(handoffViewSchema),
});
export type ListSessionHandoffsResponse = z.infer<
  typeof listSessionHandoffsResponseSchema
>;
