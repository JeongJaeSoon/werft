import { z } from "zod";
import { routineScheduleSchema } from "../domain/routine-schedule.ts";
import {
  receiptIdSchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/index.ts";
import { messageInputSchema } from "../shared/message-text.ts";
import { sessionTitleSchema } from "./session.ts";

// The signed-in person's own routines with the assistant, from the console.

const words = {
  name: sessionTitleSchema,
  instructions: messageInputSchema,
  schedule: routineScheduleSchema,
  time_zone: z.string().min(1),
};
const revision = z.int().min(0);

export const createPersonRoutineRequestSchema = z
  .object({
    id: z.uuid().meta({
      description:
        "Chosen by the caller: the same id sent again makes nothing more.",
    }),
    ...words,
  })
  .strict();
export type CreatePersonRoutineRequest = z.infer<
  typeof createPersonRoutineRequestSchema
>;

export const editPersonRoutineRequestSchema = z
  .object({ ...words, revision })
  .strict();
export type EditPersonRoutineRequest = z.infer<
  typeof editPersonRoutineRequestSchema
>;

export const startPersonRoutineRequestSchema = z.object({ revision }).strict();
export type StartPersonRoutineRequest = z.infer<
  typeof startPersonRoutineRequestSchema
>;

export const personRoutineSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    instructions: z.string(),
    schedule: routineScheduleSchema,
    time_zone: z.string(),
    state: z.enum(["draft", "on", "paused", "ended"]).meta({
      description:
        "`draft`: written by the assistant and never run until the person starts it. `ended`: a one-time routine whose one run is over.",
    }),
    paused_reason: z.enum(["person", "misses", "unable"]).nullable().meta({
      description:
        "`unable`: when its time came, the person could not use the assistant.",
    }),
    next_run_at: timestampSchema.nullable(),
    replaces_id: z.uuid().nullable().meta({
      description:
        "On a draft: the routine whose words it takes the place of once started.",
    }),
    revision: revision.meta({
      description: "Send it back with an edit or a start.",
    }),
    created_at: timestampSchema,
    last_run: z
      .object({
        scheduled_at: timestampSchema,
        state: z.enum(["open", "ended", "skipped", "failed"]),
        reason: z
          .enum([
            "previous_run_open",
            "server_down",
            "failed",
            "agent_stopped",
            "budget_refused",
            "budget_zero",
            "provider_refused",
          ])
          .nullable(),
        missed_count: z.int().min(0),
        session_id: sessionIdSchema.nullable(),
        answer_not_saved: z.boolean().optional().meta({
          description:
            "True on an ended run that gave its answer, after which its work could not be saved: files it made or changed may be gone. Absent from a server older than the field.",
        }),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type PersonRoutine = z.infer<typeof personRoutineSchema>;

export const listPersonRoutinesResponseSchema = z
  .object({ routines: z.array(personRoutineSchema) })
  .strict();
export type ListPersonRoutinesResponse = z.infer<
  typeof listPersonRoutinesResponseSchema
>;

/** `receipt_id` is null when nothing was changed, and for a draft. */
export const personRoutineResponseSchema = z
  .object({
    routine: personRoutineSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();
export type PersonRoutineResponse = z.infer<typeof personRoutineResponseSchema>;

export const deletePersonRoutineResponseSchema = z
  .object({ receipt_id: receiptIdSchema.nullable() })
  .strict();
export type DeletePersonRoutineResponse = z.infer<
  typeof deletePersonRoutineResponseSchema
>;
