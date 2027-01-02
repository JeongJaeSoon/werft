import { z } from "zod";
import {
  ROUTINE_CARD_ACT_VALUES,
  ROUTINE_CARD_PRESS_VALUES,
} from "../domain/routine-cards.ts";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import {
  agentIdSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";

// The cards an agent puts up for a routine it was asked to make, change, stop,
// run or turn back on. Nothing is done before a person presses one.

export const routineCardIdParamsSchema = z.object({ id: z.uuid() });

const routineWordsSchema = z
  .object({
    name: z.string(),
    instructions: z.string(),
    schedule: routineScheduleSchema,
    time_zone: z.string(),
  })
  .strict();
export type RoutineCardWords = z.infer<typeof routineWordsSchema>;

export const routineCardSchema = z
  .object({
    id: z.uuid(),
    agent_id: agentIdSchema.nullable().meta({
      description: "Null when the agent is not told to the caller.",
    }),
    act: z.enum(ROUTINE_CARD_ACT_VALUES),
    routine_id: z.uuid().nullable().meta({
      description: "Null for a routine nobody made yet.",
    }),
    version: z.int().min(1).meta({
      description:
        "Counts what the card has shown: a press sends back the one it was made on.",
    }),
    state: z.enum(["open", "done"]),
    before: routineWordsSchema.nullable().meta({
      description: "The routine as it is; null for one nobody made yet.",
    }),
    after: routineWordsSchema.meta({
      description: "The routine as it is once the card is pressed.",
    }),
    channel_id: z.string().nullable().meta({
      description:
        "Where its results go. Null when the channel is not told to the caller, and with `in_team_talk`.",
    }),
    channel_name: z.string().nullable(),
    in_thread: z.boolean().meta({
      description: "Its results go in one thread rather than a new one a run.",
    }),
    in_team_talk: z.boolean().optional().meta({
      description:
        "Its results go to the agent's talk with its team, each run as a thread of its own; `channel_id` is null then. Absent from a server older than the field.",
    }),
    turn_id: z.string().meta({
      description:
        "The turn it was last asked for in, of the session or the conversation.",
    }),
    decided_by_user_id: userIdSchema.nullable(),
    decided_at: timestampSchema.nullable(),
  })
  .strict();
export type RoutineCardView = z.infer<typeof routineCardSchema>;

export const listRoutineCardsQuerySchema = z
  .object({
    session_id: sessionIdSchema.optional(),
    topic_id: z.uuid().optional(),
  })
  .strict()
  .refine(
    ({ session_id, topic_id }) =>
      (session_id === undefined) !== (topic_id === undefined),
    "Give session_id or topic_id",
  );
export type ListRoutineCardsQuery = z.infer<typeof listRoutineCardsQuerySchema>;

export const listRoutineCardsResponseSchema = z
  .object({ items: z.array(routineCardSchema) })
  .strict();
export type ListRoutineCardsResponse = z.infer<
  typeof listRoutineCardsResponseSchema
>;

export const pressRoutineCardRequestSchema = z
  .object({ version: z.int().min(1) })
  .strict();
export type PressRoutineCardRequest = z.infer<
  typeof pressRoutineCardRequestSchema
>;

export const pressRoutineCardResponseSchema = z
  .object({
    outcome: z.enum(ROUTINE_CARD_PRESS_VALUES),
    card: routineCardSchema,
    unposted: z.literal(true).optional().meta({
      description:
        "Turned back on, its runs post nothing in its channel as of now: they are read in the console alone. Left out otherwise.",
    }),
  })
  .strict();
export type PressRoutineCardResponse = z.infer<
  typeof pressRoutineCardResponseSchema
>;
