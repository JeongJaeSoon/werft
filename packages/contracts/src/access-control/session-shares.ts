import { z } from "zod";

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
import { SESSION_STATE_VALUES } from "../domain/session-state.ts";
import {
  agentReleaseIdSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_MAX,
  pageSchema,
  receiptIdSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import { apiKeyIdSchema } from "./api-keys.ts";
import { auditAuthorKindSchema } from "./authorization.ts";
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
    view_only_user_ids: z.array(userIdSchema).optional().meta({
      description:
        "Those of `user_ids` chosen to only view the session. Someone not here may still only view it, for the memory it has read: `GET /v1/sessions/{id}/share/access` says so. Absent from a server older than the field, where everyone named goes on with it.",
    }),
    view_only_team_ids: z.array(teamIdSchema).optional().meta({
      description:
        "Those of `team_ids` whose people were chosen to only view the session, as `view_only_user_ids`. Someone also in a named team that is not here may go on with it.",
    }),
    /** 0 while the scope was never changed from the workspace default. */
    revision: revisionSchema,
    updated_by: userIdSchema.nullable(),
    updated_at: timestampSchema.nullable(),
    audience_limited: z.boolean().meta({
      description:
        "True when `workspace` does not reach every member just by being one, whatever `scope` is now: the session is an agent's. Owners, the agent's managers and the people in its managing team and additional teams are inside; `audience` says who else it reaches. `people` and `team` still reach whom they name.",
    }),
    audience_teams: z.array(z.string()).optional().meta({
      description:
        "While `audience_limited` holds, the names of the teams whose people `workspace` reaches: the team that managed the agent when the session was last shared with it and, while it still does, the teams added to the agent. Absent otherwise, to an API key, and from a server older than the field.",
    }),
    audience: z.enum(SESSION_AUDIENCE_VALUES).optional().meta({
      description:
        "Who `workspace` reaches beside its creator, whatever `scope` is now: every member (`workspace`), those inside the agent (`managing_team`), whoever may use it (`agent_users`, a public channel's session) or its private channel's current members who may use it (`channel_members`). With `channel_members`, a `people` or `team` scope reaches only those of the named who are in the channel now, and `workspace` cannot be set until the channel is public. Absent for a private channel's session whose `scope` is `private`, for one of a private channel the caller cannot see, and from a server older than the field.",
    }),
  })
  .strict();

const targetAccessSchema = z.enum(["continue", "view"]);

export const sessionShareAccessSchema = z
  .object({
    users: z.array(
      z.object({ user_id: userIdSchema, access: targetAccessSchema }).strict(),
    ),
    teams: z.array(
      z.object({ team_id: teamIdSchema, access: targetAccessSchema }).strict(),
    ),
    memory_team_ids: z.array(teamIdSchema).meta({
      description:
        "The teams whose memory the session has read. People who cannot read that memory only view the session.",
    }),
  })
  .strict();
export type SessionShareAccess = z.infer<typeof sessionShareAccessSchema>;

export const setSessionShareResponseSchema = z
  .object({
    share: sessionShareSchema,
    /** Null when the share was already as asked. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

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
        result_withheld: z
          .strictObject({
            reason: z.enum([
              "personal_connection",
              "connection_not_recorded",
              "may_hold_personal",
            ]),
            is_error: z.boolean().nullable(),
            at: timestampSchema,
          })
          .optional()
          .meta({
            description:
              "Set when `result` is null because a person's own MCP connection brought it (`personal_connection`), whose did was not recorded (`connection_not_recorded`), or it was read in the workspace or printed by a command after such a call and may hold what that brought (`may_hold_personal`).",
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
    agent_settings_id: agentReleaseIdSchema.nullable(),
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

const hiddenAtSchema = timestampSchema.nullable().meta({
  description: "When it was hidden; null while it is not hidden.",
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
      state: z.enum(SESSION_STATE_VALUES).optional().meta({
        description:
          "As the session's own `state`. Absent from a server older than the field.",
      }),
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

/** Numbers, links and states only: no title and no text of the session. */
export const adminClosePullRequestsResponseSchema = z
  .object({
    pull_requests: z.array(
      z
        .object({
          number: z.number().int().positive(),
          state: z.enum(["closed", "merged", "open"]).meta({
            description:
              "`open` when this request did not close it: it could not, or the session was no longer frozen by then, and GitHub may not have been asked about it. `retryable` says whether to send the request again.",
          }),
          emergency_stopped: z.literal(true).optional().meta({
            description:
              "An emergency stop holds the session, so it was left open. Close it on GitHub, or send the request again once the stop is lifted.",
          }),
          retryable: z.boolean().optional().meta({
            description:
              "With `open`: true when sending the request again may close it, as after GitHub did not answer or its rate limit; false when someone has to change something first, or close it on GitHub. Absent when the session was no longer frozen, and from a server older than the field.",
          }),
          url: z.url().optional().meta({
            description:
              "Its address on GitHub. Absent from a server older than the field.",
          }),
        })
        .strict(),
    ),
  })
  .strict();
export type AdminClosePullRequestsResponse = z.infer<
  typeof adminClosePullRequestsResponseSchema
>;

// Ids, a state and times only: a session behind a private channel is
// revoked by an owner outside it, so nothing of its content comes back.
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
export type SetSessionShareResponse = z.infer<
  typeof setSessionShareResponseSchema
>;
export type AuditReadResponse = z.infer<typeof auditReadResponseSchema>;
export type AuditToolCallsResponse = z.infer<
  typeof auditToolCallsResponseSchema
>;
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
