import { z } from "zod";
import { agentIdSchema, receiptIdSchema } from "../shared/index.ts";

/** Why the agent is stopped, or turned on again: required, kept in the receipt. */
export const agentEmergencyStopRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();

/**
 * What an emergency stop of the agent would stop now, as counts only: they
 * cover sessions the reader may not see, so none is named.
 */
export const agentEmergencyStopPreviewSchema = z
  .object({
    agent_id: agentIdSchema,
    open_sessions: z.number().int().nonnegative(),
    running_turns: z.number().int().nonnegative(),
  })
  .strict();

/**
 * What an emergency stop of the agent stopped, as counts only: nothing
 * anyone wrote in its sessions or conversations is returned.
 */
export const agentEmergencyStopResponseSchema = z
  .object({
    agent_id: agentIdSchema,
    stopped: z
      .object({
        sessions: z.number().int().nonnegative(),
        turns: z.number().int().nonnegative(),
        posts: z.number().int().nonnegative(),
      })
      .strict(),
    receipt_id: receiptIdSchema,
  })
  .strict();

/**
 * The agent is on again, or was not stopped: then `receipt_id` is null and
 * nothing was written.
 */
export const reenableAgentResponseSchema = z
  .object({
    agent_id: agentIdSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export type AgentEmergencyStopRequest = z.infer<
  typeof agentEmergencyStopRequestSchema
>;
export type AgentEmergencyStopPreview = z.infer<
  typeof agentEmergencyStopPreviewSchema
>;
export type AgentEmergencyStopResponse = z.infer<
  typeof agentEmergencyStopResponseSchema
>;
export type ReenableAgentResponse = z.infer<typeof reenableAgentResponseSchema>;
