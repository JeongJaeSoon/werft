import { z } from "zod";
import { sessionIdSchema, timestampSchema } from "../shared/index.ts";

/** Why a session is not carried on, whoever asks. */
export const SESSION_CARRY_REFUSALS = [
  "admin_terminated",
  "execution_revoked",
  "source_deleted",
  "awaiting_takeover",
  "handed_work",
  "preview",
  "private_channel",
  "nothing_said",
  "not_private",
  "no_team",
  "not_in_team",
] as const;
const carryRefusalSchema = z.enum(SESSION_CARRY_REFUSALS).nullable();

export const sessionCarriedFromSchema = z.object({
  session_id: sessionIdSchema.nullable(),
  title: z.string().min(1).nullable(),
  readable: z.boolean(),
});
export type SessionCarriedFrom = z.infer<typeof sessionCarriedFromSchema>;

export const sessionCarryOnSchema = z.object({
  private_refused: carryRefusalSchema,
  team_refused: carryRefusalSchema,
});
export type SessionCarryOn = z.infer<typeof sessionCarryOnSchema>;

export const carriedTurnSchema = z.object({
  asked: z.string().nullable().meta({
    description:
      "What a person wrote; null when the platform or an agent wrote the turn's input.",
  }),
  asked_by: z.string().nullable().meta({
    description: "Who wrote it, by their name when the session was carried on.",
  }),
  answered: z.string().nullable().meta({
    description: "What the agent said in answer; null when it said nothing.",
  }),
  said_at: timestampSchema,
  withheld: z.boolean().meta({
    description:
      "True when the Slack message the turn came from was deleted: its words are then null.",
  }),
});
export type CarriedTurnView = z.infer<typeof carriedTurnSchema>;

export const listCarriedTurnsResponseSchema = z.object({
  items: z.array(carriedTurnSchema),
});
export type ListCarriedTurnsResponse = z.infer<
  typeof listCarriedTurnsResponseSchema
>;
