import { z } from "zod";
import {
  opaqueCursorSchema,
  personSchema,
  photoUrlSchema,
  timestampSchema,
} from "../shared/index.ts";

export const AUDIT_EVENT_KIND_VALUES = ["decision", "receipt"] as const;
export const auditEventKindSchema = z.enum(AUDIT_EVENT_KIND_VALUES);

export const AUDIT_EXPORT_MEDIA_TYPE = "application/x-ndjson";

export const auditEventSchema = z
  .object({
    kind: auditEventKindSchema,
    id: z.uuid(),
    at: timestampSchema,
    // Null on receipts written before requests carried one.
    request_id: z.string().nullable(),
    actor: z
      .object({
        principal_kind: z.string().nullable().meta({
          description:
            "What asked: `user`, `api_key` or `installation`. A later version may store others; each is given as it is stored.",
        }),
        principal_id: z.string().nullable(),
        user_id: z.string().nullable(),
        agent_id: z.string().nullable(),
        agent_hidden: z.literal(true).optional().meta({
          description:
            "Only on a row of an agent the caller is not told of: `agent_id` is null then. Filtering by that agent's id answers as for an id that is no agent's. Absent from a server older than the field.",
        }),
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
        "A decision's reason, or the `error.code` of a receipt that did not succeed, as GET /v1/receipts/{id} has it beside its message (null from a server older than that). Null on every other receipt. Two values are no error's code: `more_refusals` on the one summary of a turn's MCP refusals past the cap: the later ones are not recorded one by one, and `said_by_person` on a push whose answer never came: the actor looked at GitHub and said how it ended, and pushed nothing.",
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
          "Only on the `revoke_api_key` receipt of an owner revoking a member's key: the key's name and the reason given. The name is null for a key without one. Both are null, with no `target.id` either, for who may not list that member's keys.",
      }),
    egress_block: z.literal(true).optional().meta({
      description:
        "Only on an `allow_egress_destination` or `remove_egress_destination` receipt whose row is a block: the row that was added or removed shuts the address.",
    }),
    package: z
      .object({
        registry: z.string(),
        name: z.string(),
        version: z.string(),
        reason: z.string(),
      })
      .strict()
      .optional()
      .meta({
        description:
          "Only on a `fetch_package` receipt, for who sees its session: the refused package (`version` `*`: every version) and why, `known_malware` or `release_too_new`.",
      }),
    renamed: z
      .object({ before: z.string(), after: z.string() })
      .strict()
      .optional()
      .meta({ description: "Only on a `rename_workspace` receipt." }),
    connection_layer: z.enum(["workspace", "agent", "user"]).optional().meta({
      description:
        "Only on a `connect_workspace_mcp_server` or `disconnect_workspace_mcp_server` receipt: whether the connection is the workspace's, an agent's or a person's own (`user`). Which server a person connected is not told. Absent from a server older than the field.",
    }),
    token_revocation: z
      .object({ server: z.string().nullable(), outcome: z.string() })
      .strict()
      .optional()
      .meta({
        description:
          "Only on a `revoke_mcp_token` receipt: the MCP server's name when the token was given up, and what became of the token. `server` is null for a person's own connection, and for a row that does not say whose it was. `revoked`: the service took it back. `same_account`: the service was not told, since another connection uses the same account. `no_way`: the service offers no way to revoke. `refused`: the service refused. `gave_up`: the service did not answer. Absent from a server older than the field.",
      }),
    automatic: z.literal(true).optional().meta({
      description:
        "Only on a receipt of what the platform did by itself, with no one asking, such as revoking a token or reading a skill repository after a push or once a day. `actor` holds nothing then. Absent from a server older than the field, and from a row that does not tell who asked. What a check of a skill repository wrote because a person asked for the check has that person as `actor.user_id`, with no principal.",
    }),
    operator: z.literal(true).optional().meta({
      description:
        "Only on a receipt of a command run on the server, such as making a link that sets a password, and of what that link was used for. `actor` holds nothing then: the command does not know who ran it. Absent from a server older than the field.",
    }),
    cause: z
      .object({
        kind: z.enum(["slack", "login_provider"]),
        name: z.string().nullable(),
      })
      .strict()
      .optional()
      .meta({
        description:
          "Only on an `automatic` receipt of what the platform did on another service's word, such as disabling a member whose account was turned off there: Slack, or the company's sign-in service by the `name` it had then. `name` is null for Slack, and where the row does not keep it. Absent from a server older than the field.",
      }),
    recheck_of: z.uuid().optional().meta({
      description:
        "The `id` of the first receipt of the same request, on a receipt written because a session's outgoing request was authorized again after the answer was lost. Absent otherwise, and on rows from before it was kept.",
    }),
    counted: z
      .object({
        count: z.number().int().positive(),
        last_at: timestampSchema,
      })
      .strict()
      .optional()
      .meta({
        description:
          "Only on an ordinary allow or a refusal of a read (`GET`): the row stands for every such read by the same person, the same way (a sign-in, or one API key), of the same target, answered for the same reason, within one hour (UTC). `count` is how many there were, `at` the first and `last_at` the last; `request_id` is the first one's.",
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

export type AuditEventKind = z.infer<typeof auditEventKindSchema>;
export type AuditEvent = z.infer<typeof auditEventSchema>;
export type ListAuditEventsResponse = z.infer<
  typeof listAuditEventsResponseSchema
>;
export type ListAuditActorsResponse = z.infer<
  typeof listAuditActorsResponseSchema
>;
export type CountAuditEventsResponse = z.infer<
  typeof countAuditEventsResponseSchema
>;
