import { z } from "zod";

import { storesAsSent } from "../api/direct-message-writes.ts";
import { toolResultSchema } from "../api/event.ts";
import {
  admissionStateSchema,
  sessionDetailSchema,
  sessionStatusSchema,
} from "../api/session.ts";
import { turnSummarySchema } from "../api/turn.ts";
import {
  conversationKindSchema,
  conversationTopicIdSchema,
} from "../domain/conversation.ts";
import {
  agentReleaseIdSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  pageSchema,
  receiptIdSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { apiKeyIdSchema } from "./api-keys.ts";
import {
  AUDIT_READ_CATEGORY_VALUES,
  auditAuthorKindSchema,
} from "./authorization.ts";
import { teamIdSchema } from "./teams.ts";

// Who sees a session: its creator alone, the people or teams it
// names, the whole workspace, or the current members of the private Slack
// channel it came from. Slack DMs start private, private channels
// private_channel; public channel, web and API sessions start
// workspace-wide.
export const SESSION_SHARE_SCOPE_VALUES = [
  "private",
  "people",
  "team",
  "workspace",
  "private_channel",
] as const;
export const sessionShareScopeSchema = z.enum(SESSION_SHARE_SCOPE_VALUES);

/**
 * What a person may set. `private_channel` follows the channel the session
 * came from and is never chosen.
 */
export const SETTABLE_SESSION_SHARE_SCOPE_VALUES = [
  "private",
  "people",
  "team",
  "workspace",
] as const satisfies readonly (typeof SESSION_SHARE_SCOPE_VALUES)[number][];

export const SESSION_SHARE_TARGET_LIMIT = 100;

/** Who a session's `workspace` (or `private_channel`) scope reaches. */
export const SESSION_AUDIENCE_VALUES = [
  "workspace",
  "managing_team",
  "agent_users",
  "channel_members",
] as const;

export const sessionShareSchema = z
  .object({
    session_id: sessionIdSchema,
    scope: sessionShareScopeSchema,
    user_ids: z.array(userIdSchema),
    team_ids: z.array(teamIdSchema),
    /** 0 while the scope was never changed from the workspace default. */
    revision: revisionSchema,
    updated_by: userIdSchema.nullable(),
    updated_at: timestampSchema.nullable(),
    audience_limited: z.boolean().meta({
      description:
        "True when `workspace` does not reach every member just by being one, whatever `scope` is now: the agent's managing team is not the holding team that took agents which had none (those stay visible to every member until moved to a real team). Owners, admins, the agent's admins and its managing team's members are inside; `audience` says who else it reaches. `people` and `team` still reach whom they name.",
    }),
    audience: z.enum(SESSION_AUDIENCE_VALUES).optional().meta({
      description:
        "Who `workspace` reaches beside its creator, whatever `scope` is now: every member (`workspace`), those inside the agent (`managing_team`), whoever may use it (`agent_users`, a public channel's session) or its private channel's current members who may use it (`channel_members`). Absent for a private channel's session whose `scope` is not `private_channel`, and from a server older than the field.",
    }),
  })
  .strict();

export const setSessionShareRequestSchema = z
  .object({
    scope: z.enum(SETTABLE_SESSION_SHARE_SCOPE_VALUES),
    user_ids: z.array(userIdSchema).max(SESSION_SHARE_TARGET_LIMIT).optional(),
    team_ids: z.array(teamIdSchema).max(SESSION_SHARE_TARGET_LIMIT).optional(),
    expected_revision: revisionSchema.optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    // Targets belong to the scope that names them, and that scope names one.
    for (const [key, scope] of [
      ["user_ids", "people"],
      ["team_ids", "team"],
    ] as const) {
      const count = body[key]?.length ?? 0;
      if (body.scope === scope ? count === 0 : count > 0) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message:
            body.scope === scope
              ? `scope ${scope} names at least one target`
              : `only scope ${scope} takes ${key}`,
        });
      }
    }
  });

export const setSessionShareResponseSchema = z
  .object({
    share: sessionShareSchema,
    /** Null when the share was already as asked. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

// Kept in a text column and an event: Postgres refuses a NUL and changes a
// lone surrogate, so either is a bad request, not a failed write.
export const justificationSchema = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(storesAsSent);

// Optional here and required by the policy, so a read that leaves one out or
// sends only whitespace is refused as `justification_required` and recorded
// as refused. A category is an enum, so an empty one is a 400.
const auditReasonText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine(storesAsSent)
    .transform((text) => text || undefined)
    .optional();

/**
 * An admin reading a session outside its share. It needs all three parts of
 * the reason, which are kept with the decision; the read changes nothing.
 */
export const auditReadRequestSchema = z
  .object({
    justification_category: z
      .enum(AUDIT_READ_CATEGORY_VALUES)
      .optional()
      .describe("The kind of reason for the read."),
    justification: auditReasonText(1000).describe("Why the session is read."),
    justification_reference: auditReasonText(200).describe(
      "The record kept outside Werft that the read answers to, such as a ticket number, an incident number or a link.",
    ),
    cursor: opaqueCursorSchema.optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(PAGE_LIMIT_MAX)
      .default(PAGE_LIMIT_DEFAULT),
  })
  .strict();

/** One row of `auditTargetSchema`'s conversations, and no other of its own. */
export const conversationAuditReadRequestSchema = auditReadRequestSchema.extend(
  {
    topic_id: conversationTopicIdSchema.nullable().meta({
      description:
        "The `topic_id` of the row to read, as the audit target list gave it. Null reads what was written in no thread or topic.",
    }),
  },
);

export const auditReadResponseSchema = z
  .object({
    session: sessionDetailSchema,
    turns: pageSchema(
      turnSummarySchema.extend({
        message_hidden: z.boolean().default(false).meta({
          description: "True when `audit_slack_text_hidden` emptied `message`.",
        }),
        author_kind: auditAuthorKindSchema.nullable().optional().meta({
          description:
            "Who sent `message` in Slack, as Slack said when it came: a member of the company, a `guest`, someone of another organization (`external`), or `unconfirmed` when that was not kept. In a turn that goes on with people's answers `message` is those answers, so this is who answered, and `unconfirmed` when more than one person did. Null for a message sent elsewhere and while `message_hidden` is true. Absent from a server before the field.",
        }),
        answer: z.string().nullable().default(null).meta({
          description:
            "The text the agent wrote in the turn, without what its subagents wrote. It includes text from failed attempts and text written after the turn ended, so it can differ from the reply people received. It stays when `audit_slack_text_hidden` is on, and when Slack deleted the instruction. Null when there is none, when the events were moved to the archive, and from a server before the field.",
        }),
        answer_archived: z.boolean().optional().meta({
          description:
            "True when the turn's events were moved to the archive, so `answer` cannot be read here. Absent from a server before the field.",
        }),
        tools: z
          .array(
            z.strictObject({
              name: z.string().min(1),
              count: z.number().int().positive(),
            }),
          )
          .default([])
          .meta({
            description:
              "The tools the turn called and how often, from the tool call audit. `POST /v1/sessions/{id}/turns/{turn_id}/audit-tool-calls` reads their inputs and results. Empty for a turn without calls, and from a server before the field.",
          }),
      }),
    ),
    title_hidden: z.boolean().default(false).meta({
      description:
        "True when `audit_slack_text_hidden` removed `session.title`.",
    }),
  })
  .strict();

/** The reason alone: one turn's tool calls come in one answer. */
export const auditToolCallsRequestSchema = auditReadRequestSchema.omit({
  cursor: true,
  limit: true,
});

/** The most characters of inputs and results one answer holds. */
export const AUDIT_TOOL_CALLS_MAX_CHARS = 4_000_000;

export const auditToolCallsResponseSchema = z
  .object({
    calls: z.array(
      z.strictObject({
        tool_call_id: z.string(),
        name: z.string(),
        input: z.unknown().optional().meta({
          description: "Absent when `withheld` is true.",
        }),
        result: toolResultSchema.omit({ tool_call_id: true }).nullable().meta({
          description:
            "Null when the turn's events hold no result for the call, and when `withheld` is true.",
        }),
      }),
    ),
    withheld: z.boolean().meta({
      description:
        "True when the turn's instruction was deleted in Slack: the calls carry their names alone, as on the session screen.",
    }),
    truncated: z.boolean().meta({
      description:
        "True when later calls were left out because the inputs and results passed the size one answer holds.",
    }),
  })
  .strict();

export const ADMIN_SESSION_LIST_LIMIT = 200;

/** What a manager sees of every session: who, what and when, no content. */
export const adminSessionSchema = z
  .object({
    session_id: sessionIdSchema,
    created_by_user_id: userIdSchema.nullable(),
    created_by_api_key_id: apiKeyIdSchema.nullable(),
    agent_release_id: agentReleaseIdSchema.nullable(),
    status: sessionStatusSchema,
    admission_state: admissionStateSchema,
    share_scope: sessionShareScopeSchema,
    created_at: timestampSchema,
    takeover_required_at: timestampSchema.nullable(),
  })
  .strict();

export const listAdminSessionsResponseSchema = z
  .object({ items: z.array(adminSessionSchema).max(ADMIN_SESSION_LIST_LIMIT) })
  .strict();

export const auditTargetsQuerySchema = z
  .object({
    user_id: userIdSchema.describe("Whose conversations and sessions to list."),
    cursor: opaqueCursorSchema.optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(PAGE_LIMIT_MAX)
      .default(PAGE_LIMIT_DEFAULT),
  })
  .strict();

const hiddenAtSchema = timestampSchema.nullable().meta({
  description: "When an admin hid it; null while it is not hidden.",
});

/** Ids, kinds, counts and times only: nothing anyone wrote. */
export const auditTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("conversation"),
      id: z.uuid(),
      topic_id: conversationTopicIdSchema.nullable().meta({
        description:
          "The Slack thread or DM topic of the conversation this row is. Null for the row of what was written in none.",
      }),
      conversation_kind: conversationKindSchema,
      agent_id: z.uuid(),
      last_activity_at: timestampSchema,
      hidden_at: hiddenAtSchema,
      turn_count: z.number().int().min(0),
    })
    .strict(),
  z
    .object({
      kind: z.literal("session"),
      id: sessionIdSchema,
      agent_id: z.uuid().nullable(),
      last_activity_at: timestampSchema,
      hidden_at: hiddenAtSchema,
      status: sessionStatusSchema,
      share_scope: sessionShareScopeSchema,
      frozen: z.boolean().meta({
        description: "Frozen when its owner was disabled.",
      }),
    })
    .strict(),
]);

export const listAuditTargetsResponseSchema = z
  .object({
    items: z.array(auditTargetSchema).max(PAGE_LIMIT_MAX),
    next_cursor: opaqueCursorSchema.nullable(),
  })
  .strict();

export const adminTerminateSessionRequestSchema = z
  .object({
    expected_revision: revisionSchema,
    justification: justificationSchema,
  })
  .strict();

export const adminClosePullRequestsRequestSchema = z
  .object({ justification: justificationSchema })
  .strict();

/** Numbers and states only: no title and no text of the session. */
export const adminClosePullRequestsResponseSchema = z
  .object({
    pull_requests: z.array(
      z
        .object({
          number: z.number().int().positive(),
          state: z.enum(["closed", "merged", "open"]).meta({
            description:
              "`open` when it could not be closed. Send the request again to try those.",
          }),
        })
        .strict(),
    ),
  })
  .strict();
export type AdminClosePullRequestsResponse = z.infer<
  typeof adminClosePullRequestsResponseSchema
>;

/** The reason is kept on the session and its audit event. */
export const adminSessionExecutionRequestSchema = z
  .object({ reason: justificationSchema })
  .strict();

// Ids, a state and times only: a session behind a private channel is
// revoked by an admin outside it, so nothing of its content comes back.
export const adminRevokeSessionExecutionResponseSchema = z
  .object({
    session_id: sessionIdSchema,
    state: z.literal("revoked"),
    revoked_at: timestampSchema,
    receipt_id: receiptIdSchema.nullable().meta({
      description: "Null when the session was already revoked.",
    }),
    receipt_status: z.enum(["accepted", "succeeded"]).nullable(),
  })
  .strict();

export const adminRestoreSessionExecutionResponseSchema = z
  .object({
    session_id: sessionIdSchema,
    state: z.enum(["restored", "not_revoked"]),
  })
  .strict();

export type SessionShareScope = z.infer<typeof sessionShareScopeSchema>;
export type SessionShareView = z.infer<typeof sessionShareSchema>;
export type SetSessionShareRequest = z.infer<
  typeof setSessionShareRequestSchema
>;
export type SetSessionShareResponse = z.infer<
  typeof setSessionShareResponseSchema
>;
export type AuditReadRequest = z.infer<typeof auditReadRequestSchema>;
export type ConversationAuditReadRequest = z.infer<
  typeof conversationAuditReadRequestSchema
>;
export type AuditReadResponse = z.infer<typeof auditReadResponseSchema>;
export type AuditToolCallsRequest = z.infer<typeof auditToolCallsRequestSchema>;
export type AuditToolCallsResponse = z.infer<
  typeof auditToolCallsResponseSchema
>;
export type AuditTargetsQuery = z.infer<typeof auditTargetsQuerySchema>;
export type AuditTarget = z.infer<typeof auditTargetSchema>;
export type ListAuditTargetsResponse = z.infer<
  typeof listAuditTargetsResponseSchema
>;
export type AdminSession = z.infer<typeof adminSessionSchema>;
export type ListAdminSessionsResponse = z.infer<
  typeof listAdminSessionsResponseSchema
>;
export type AdminRevokeSessionExecutionResponse = z.infer<
  typeof adminRevokeSessionExecutionResponseSchema
>;
export type AdminRestoreSessionExecutionResponse = z.infer<
  typeof adminRestoreSessionExecutionResponseSchema
>;
