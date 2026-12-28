import { z } from "zod";
import {
  agentIdSchema,
  opaqueCursorSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { auditEventKindSchema } from "./audit-log.ts";

// What the audit log is asked with. Apart from the answers, which the core
// package's `./schemas` entry carries.

export const AUDIT_EVENTS_LIMIT_DEFAULT = 50;
export const AUDIT_EVENTS_LIMIT_MAX = 200;

const optionalText = (max: number) => z.string().min(1).max(max).optional();

export const listAuditEventsQuerySchema = z
  .object({
    from: timestampSchema.optional().meta({
      description:
        "Keeps rows at or after this time. A time before the retention window reads as the window's start (`retention_start`).",
    }),
    to: timestampSchema.optional().meta({
      description: "Keeps rows before this time.",
    }),
    kind: auditEventKindSchema.optional().meta({
      description:
        "`decision` keeps the access decisions, `receipt` the commands. Both without it.",
    }),
    actor_user_id: userIdSchema.optional().meta({
      description: "Keeps the rows of what this person did or tried to do.",
    }),
    agent_id: agentIdSchema.optional().meta({
      description: "Keeps the rows whose `actor.agent_id` is this agent.",
    }),
    action: optionalText(128).meta({
      description:
        "Keeps one action: a decision's `action` or a receipt's operation.",
    }),
    outcome: optionalText(64).meta({
      description:
        "Keeps one outcome: a decision's (`allow`, `deny`, `redact`, `require_approval`) or a receipt's status.",
    }),
    include_ordinary_allows: z.literal("true").optional().meta({
      description:
        "Also keeps the ordinary allows: an allowed read of a workspace, an agent or a session, an allowed `GET` that only needed the right to change what it shows (not an export of the settings or the permissions), and an allowed session write (submit, control, recover, rename) with no reason given. Without it the decisions listed are the refusals and the allows of management, approval and Slack input.",
    }),
    justification_category: optionalText(64).meta({
      description: "Keeps decisions of this `justification_category`.",
    }),
    cursor: opaqueCursorSchema.optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(AUDIT_EVENTS_LIMIT_MAX)
      .default(AUDIT_EVENTS_LIMIT_DEFAULT),
  })
  .strict();

export const countAuditEventsQuerySchema = listAuditEventsQuerySchema
  .omit({ cursor: true, limit: true })
  .strict();

export type ListAuditEventsQuery = z.infer<typeof listAuditEventsQuerySchema>;
export type CountAuditEventsQuery = z.infer<typeof countAuditEventsQuerySchema>;
