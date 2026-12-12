import { z } from "zod";
import {
  pageSchema,
  paginationQuerySchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/ids.ts";

// A destination the egress proxy refused a session's engine: host and port
// only, once per turn and destination.

export const sessionEgressDenialSchema = z.object({
  /** Null for a refusal outside a turn. */
  turn_id: turnIdSchema.nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  created_at: timestampSchema,
});

export const listSessionEgressDenialsQuerySchema = paginationQuerySchema;

export const listSessionEgressDenialsResponseSchema = pageSchema(
  sessionEgressDenialSchema,
);

/**
 * One destination refused an agent's sessions, every refusal still kept
 * folded into one line: the same host and port for the same agent.
 */
export const egressDenialSummarySchema = z.object({
  /** Null for sessions that ran without an agent. */
  agent_id: z.uuid().nullable(),
  host: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  first_denied_at: timestampSchema,
  last_denied_at: timestampSchema,
  /** One per turn the destination was refused in, however often within it. */
  denied_turns: z.number().int().min(1),
});

export const listEgressDenialSummariesQuerySchema = paginationQuerySchema;

export const listEgressDenialSummariesResponseSchema = pageSchema(
  egressDenialSummarySchema,
);

export type SessionEgressDenial = z.infer<typeof sessionEgressDenialSchema>;
export type EgressDenialSummary = z.infer<typeof egressDenialSummarySchema>;
export type ListEgressDenialSummariesQuery = z.infer<
  typeof listEgressDenialSummariesQuerySchema
>;
export type ListEgressDenialSummariesResponse = z.infer<
  typeof listEgressDenialSummariesResponseSchema
>;
export type ListSessionEgressDenialsQuery = z.infer<
  typeof listSessionEgressDenialsQuerySchema
>;
export type ListSessionEgressDenialsResponse = z.infer<
  typeof listSessionEgressDenialsResponseSchema
>;
