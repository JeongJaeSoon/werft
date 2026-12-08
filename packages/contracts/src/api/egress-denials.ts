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

export type SessionEgressDenial = z.infer<typeof sessionEgressDenialSchema>;
export type ListSessionEgressDenialsQuery = z.infer<
  typeof listSessionEgressDenialsQuerySchema
>;
export type ListSessionEgressDenialsResponse = z.infer<
  typeof listSessionEgressDenialsResponseSchema
>;
