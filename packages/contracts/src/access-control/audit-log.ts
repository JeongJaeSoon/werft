import { z } from "zod";
import {
  agentIdSchema,
  opaqueCursorSchema,
  personSchema,
  photoUrlSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { principalKindSchema } from "./authorization.ts";

export const AUDIT_EVENT_KIND_VALUES = ["decision", "receipt"] as const;
export const auditEventKindSchema = z.enum(AUDIT_EVENT_KIND_VALUES);

export const AUDIT_EVENTS_LIMIT_DEFAULT = 50;
export const AUDIT_EVENTS_LIMIT_MAX = 200;

export const AUDIT_EXPORT_MEDIA_TYPE = "application/x-ndjson";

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

export const auditEventSchema = z
  .object({
    kind: auditEventKindSchema,
    id: z.uuid(),
    at: timestampSchema,
    // Null on receipts written before requests carried one.
    request_id: z.string().nullable(),
    actor: z
      .object({
        principal_kind: principalKindSchema.nullable(),
        principal_id: z.string().nullable(),
        user_id: z.string().nullable(),
        agent_id: z.string().nullable(),
      })
      .strict(),
    action: z.string().meta({
      description: "A decision's action, or a receipt's operation.",
    }),
    target: z
      .object({
        kind: z.string(),
        id: z.string().nullable(),
        name: z.string().nullable().optional().meta({
          description:
            "The target's name now. Null when it is deleted, has none or is not the caller's to see; the answer does not say which.",
        }),
        // For a target that is a person. An export has none.
        photo_url: photoUrlSchema,
      })
      .strict()
      .meta({
        description:
          "What the row is about: a decision's resource, or what a receipt's `target_ref` names (`session`, a resource kind, or `user`). No `id` for who is not told of its agent, or may not list the member's key it is.",
      }),
    turn_id: z.number().int().positive().optional().meta({
      description:
        "Only on a `session.audit_read` row that opened one turn's tool calls: that turn's position in the session in `target`.",
    }),
    outcome: z.string().meta({
      description: "A decision's outcome, or a receipt's status.",
    }),
    reason_code: z.string().nullable().meta({
      description:
        "A decision's reason. Null on receipts (GET /v1/receipts/{id} has their error), except `more_refusals` on the one summary of a turn's MCP refusals past the cap: the later ones are not recorded one by one, and `said_by_person` on a push whose answer never came: the actor looked at GitHub and said how it ended, and pushed nothing.",
    }),
    // Optional, so a newer client still reads an older server.
    justification: z.string().nullable().optional().meta({
      description: "The reason the person wrote.",
    }),
    // Free text like `action`, though requests take only the listed values.
    justification_category: z.string().nullable().optional(),
    justification_reference: z.string().nullable().optional().meta({
      description: "An audit read's outside record, such as a ticket.",
    }),
    // Free text like `action`: rows outlive the vocabulary that wrote them.
    surface: z.string().nullable().meta({
      description:
        "Where a decision's request came from (`web`, `api`, `slack`, …); null on receipts.",
    }),
    mcp: z
      .object({ server: z.string(), tool: z.string().nullable() })
      .strict()
      .nullable()
      .meta({
        description:
          "The server and tool a `call_mcp` receipt names (`tool` null when the call named none); null on every other row.",
      }),
    routine: z
      .object({
        id: z.uuid().nullable(),
        name: z.string().nullable().meta({
          description:
            "The routine's name now. Null when the routine no longer exists, which leaves its `id` alone, and, with no `id` either, for who is not told of its agent.",
        }),
      })
      .strict()
      .optional()
      .meta({
        description:
          "Only on a `call_mcp` or `request_push` receipt of a routine's work, a turn its run asked for or the agent's own turn after it: the routine, so a screen reads \"routine, agent\" whoever else the row names. The agent is `actor.agent_id`. Absent from a server older than the field, from a turn a person sent directly, and from the agent's own turn after a person's word.",
      }),
    key_revocation: z
      .object({ name: z.string().nullable(), reason: z.string().nullable() })
      .strict()
      .optional()
      .meta({
        description:
          "Only on the `revoke_api_key` receipt of an admin revoking a member's key: the key's name and the reason given. The name is null for a key without one. Both are null, with no `target.id` either, for who may not list that member's keys.",
      }),
    egress_block: z.literal(true).optional().meta({
      description:
        "Only on an `allow_egress_destination` or `remove_egress_destination` receipt whose row is a block: the row that was added or removed shuts the address.",
    }),
    renamed: z
      .object({ before: z.string(), after: z.string() })
      .strict()
      .optional()
      .meta({ description: "Only on a `rename_workspace` receipt." }),
    counted: z
      .object({
        count: z.number().int().positive(),
        last_at: timestampSchema,
      })
      .strict()
      .optional()
      .meta({
        description:
          "Only on an ordinary allow of a read: the row stands for every such read by the same principal of the same target within one hour (UTC). `count` is how many there were, `at` the first and `last_at` the last; `request_id` is the first one's.",
      }),
  })
  .strict();

export const listAuditEventsResponseSchema = z
  .object({
    items: z.array(auditEventSchema),
    next_cursor: opaqueCursorSchema.nullable(),
    retention_start: timestampSchema.meta({
      description:
        "The start of the workspace's retention window: nothing older is listed or exported.",
    }),
  })
  .strict();

// Read with `audit_log.read` alone, so it never says what the member list does
// (email, role, teams).
export const listAuditActorsResponseSchema = z
  .object({ items: z.array(personSchema) })
  .strict();

/** Each audit count stops here; a count past it reads as `more`. */
export const AUDIT_COUNT_CAP = 1000;

export const countAuditEventsQuerySchema = listAuditEventsQuerySchema
  .omit({ cursor: true, limit: true })
  .strict();

const auditCountSchema = z
  .object({
    count: z.number().int().nonnegative().max(AUDIT_COUNT_CAP),
    more: z.boolean().meta({
      description: `True when more than ${AUDIT_COUNT_CAP} rows match: \`count\` is then ${AUDIT_COUNT_CAP}.`,
    }),
  })
  .strict();

export const countAuditEventsResponseSchema = z
  .object({
    counts: z
      .object({ decision: auditCountSchema, receipt: auditCountSchema })
      .strict()
      .meta({
        description:
          "For each `kind`, how many rows GET /v1/audit/events would list with the same filters and that `kind`, read to the last page. A `kind` in the query leaves the other at 0.",
      }),
    total: auditCountSchema,
  })
  .strict();

// The export's last line; a stream that ends without it was cut short.
export const auditExportEndSchema = z
  .object({
    kind: z.literal("end"),
    rows: z.number().int().nonnegative(),
  })
  .strict();

// Only before the first row: the workspace's earlier exports still running.
export const auditExportWaitingSchema = z
  .object({
    kind: z.literal("waiting"),
    ahead: z.number().int().positive().meta({
      description: "How many exports of this workspace go before this one.",
    }),
  })
  .strict();

// An exported row carries its own position, so a cut export resumes exactly
// after the last row it delivered.
export const auditExportRowSchema = auditEventSchema
  .extend({
    cursor: opaqueCursorSchema.meta({
      description: "Send as `cursor` to continue after this row.",
    }),
  })
  .strict();

export const auditExportLineSchema = z.union([
  auditExportWaitingSchema,
  auditExportRowSchema,
  auditExportEndSchema,
]);

export type AuditEventKind = z.infer<typeof auditEventKindSchema>;
export type ListAuditEventsQuery = z.infer<typeof listAuditEventsQuerySchema>;
export type AuditEvent = z.infer<typeof auditEventSchema>;
export type ListAuditEventsResponse = z.infer<
  typeof listAuditEventsResponseSchema
>;
export type ListAuditActorsResponse = z.infer<
  typeof listAuditActorsResponseSchema
>;
export type AuditExportRow = z.infer<typeof auditExportRowSchema>;
export type CountAuditEventsQuery = z.infer<typeof countAuditEventsQuerySchema>;
export type CountAuditEventsResponse = z.infer<
  typeof countAuditEventsResponseSchema
>;
export type AuditExportEnd = z.infer<typeof auditExportEndSchema>;
export type AuditExportWaiting = z.infer<typeof auditExportWaitingSchema>;
