import { z } from "zod";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  sessionIdSchema,
} from "../shared/ids.ts";
import { timestampSchema } from "../shared/index.ts";
import { PENDING_REQUEST_KIND_VALUES } from "./session.ts";

/** How long an answer is waited for before the overview tells of it. */
export const LONG_WAIT_MINUTES = 30;

/** What happened, in the order the timeline breaks a tie on time. */
export const TIMELINE_EVENT_KIND_VALUES = [
  "conversation_replied",
  "input_requested",
  "session_started",
  "turn_ended",
] as const;
export const timelineEventKindSchema = z.enum(TIMELINE_EVENT_KIND_VALUES);

/** How a turn ended, as the timeline groups the turn's own statuses. */
export const TIMELINE_OUTCOME_VALUES = [
  "succeeded",
  "failed",
  "stopped",
] as const;
export const timelineOutcomeSchema = z.enum(TIMELINE_OUTCOME_VALUES);

// PostgreSQL has no year 0.
export const windowEdgeSchema = timestampSchema.refine(
  (value) => value >= "0001",
);

export const timelineQuerySchema = paginationQuerySchema
  .extend({
    since: windowEdgeSchema,
    until: windowEdgeSchema.optional(),
    agent_id: agentIdSchema.optional(),
    outcome: timelineOutcomeSchema.optional(),
  })
  .strict();

/** One thing that happened. No prompt, question, answer or reply text. */
export const timelineItemSchema = z
  .object({
    id: z.string().min(1),
    kind: timelineEventKindSchema,
    at: timestampSchema,
    /** Null for a session no agent ran. */
    agent: z
      .object({ id: agentIdSchema, name: z.string() })
      .strict()
      .nullable(),
    /** Null for a conversation reply. */
    session_id: sessionIdSchema.nullable(),
    /**
     * The session's title as `GET /v1/sessions` serves it to the same
     * reader. Null for an untitled session, a title that is withheld and a
     * conversation reply. A server older than this field leaves it out.
     */
    session_title: z.string().nullable().optional(),
    /** Set on `turn_ended` only. */
    outcome: timelineOutcomeSchema.nullable(),
    /** Set on `input_requested` only. */
    request_kind: z.enum(PENDING_REQUEST_KIND_VALUES).nullable(),
  })
  .strict();

export const timelineResponseSchema = pageSchema(timelineItemSchema)
  .extend({
    /** The upper bound this read used: `until`, or the server's time when none was given. */
    as_of: timestampSchema,
  })
  .strict();

export type TimelineEventKind = z.infer<typeof timelineEventKindSchema>;
export type TimelineOutcome = z.infer<typeof timelineOutcomeSchema>;
export type TimelineQuery = z.infer<typeof timelineQuerySchema>;
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;
