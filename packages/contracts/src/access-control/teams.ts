import { z } from "zod";

import { agentSchema } from "../agents/agents.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  receiptIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import { managingTeamKeepSchema } from "./managing-team-change.ts";
import { photoUrlSchema } from "./workspaces.ts";

// Teams: a group of people in a workspace. Naming a team an
// agent's admin makes every member of it one. Every member of the workspace
// reads which teams there are and who is in them; only a workspace admin
// changes a team (`team.manage`), and a person added joins at once.

/** How many agents GET /v1/administered-agents returns at most. */
export const TEAM_LIST_LIMIT = 200;

export const teamIdSchema = z.uuid();

/**
 * A `lead` administers every agent the team manages; a `member` does not.
 * Only admins set it (`team.manage`).
 */
export const TEAM_MEMBER_ROLE_VALUES = ["lead", "member"] as const;
export const teamMemberRoleSchema = z.enum(TEAM_MEMBER_ROLE_VALUES);
export const TEAM_NAME_MAX = 100;
export const teamNameSchema = z.string().trim().min(1).max(TEAM_NAME_MAX);

export const teamIdParamsSchema = z.object({ team_id: teamIdSchema }).strict();
export const teamMemberParamsSchema = z
  .object({ team_id: teamIdSchema, user_id: userIdSchema })
  .strict();

/** A Slack channel's id (`C…`, `G…`); a direct message (`D…`) is no channel. */
export const teamSlackChannelIdSchema = z
  .string()
  .regex(/^[CG][A-Z0-9]{1,63}$/);

export const teamViewSchema = z
  .object({
    id: teamIdSchema,
    workspace_id: workspaceIdSchema,
    name: teamNameSchema,
    member_count: z.number().int().nonnegative(),
    created_by: userIdSchema.nullable(),
    created_at: timestampSchema,
    revision: z.number().int().positive(),
    managing_slack_channel_id: teamSlackChannelIdSchema
      .nullable()
      .optional()
      .meta({
        description:
          "The Slack channel where the announcements of the agents this team manages go; null until one is named. Absent from an API older than this field.",
      }),
  })
  .strict();

export const teamMemberViewSchema = z
  .object({
    user_id: userIdSchema,
    email: z.string(),
    display_name: z.string().nullable(),
    photo_url: photoUrlSchema,
    role: teamMemberRoleSchema,
    added_by: userIdSchema.nullable(),
    added_at: timestampSchema,
    /** The person's workspace membership state, as in the members list: null while active. */
    disabled_at: timestampSchema.nullable(),
  })
  .strict();

export const teamDetailSchema = teamViewSchema
  .extend({ members: z.array(teamMemberViewSchema) })
  .strict();

/**
 * A team as the workspace's other members read it: the active people in it,
 * by name and team role. Their email is the member list's, and that is for
 * those who manage members.
 */
export const teamMemberPublicViewSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string().nullable(),
    photo_url: photoUrlSchema,
    role: teamMemberRoleSchema,
  })
  .strict();

export const teamPublicDetailSchema = teamViewSchema
  .extend({ members: z.array(teamMemberPublicViewSchema) })
  .strict();

/** The whole team to an admin and to its own members; the public one to the rest. */
export const getTeamResponseSchema = z.union([
  teamDetailSchema,
  teamPublicDetailSchema,
]);

export const createTeamRequestSchema = z
  .object({ name: teamNameSchema })
  .strict();
export const updateTeamRequestSchema = createTeamRequestSchema;
/** `null` takes the channel off. */
export const setTeamManagingChannelRequestSchema = z
  .object({ channel_id: teamSlackChannelIdSchema.nullable() })
  .strict();
export const addTeamMemberRequestSchema = z
  .object({ user_id: userIdSchema })
  .strict();
export const setTeamMemberRoleRequestSchema = z
  .object({ role: teamMemberRoleSchema })
  .strict();

export const teamChangeResponseSchema = z
  .object({
    team: teamViewSchema,
    /** Null when the team already was what was asked: nothing was written. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export const deleteTeamResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();

// A team's monthly budget limit (the team's budget account). It gates no
// agent's work, which is held to the agent's own budget. Each part may be
// unset; with neither the team has no limit. The cost fits the ledger's
// numeric(14, 6).
export const TEAM_BUDGET_COST_USD_MAX = 99_999_999;
export const teamBudgetLimitSchema = z
  .object({
    cost_usd: z
      .number()
      .nonnegative()
      .max(TEAM_BUDGET_COST_USD_MAX)
      .nullable()
      .meta({
        description:
          "USD a month, to six decimals; null leaves cost unlimited.",
      }),
    tokens: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER)
      .nullable()
      .meta({ description: "Tokens a month; null leaves tokens unlimited." }),
  })
  .strict();
// The limit row's last write. Clients compare it and send it back; it is
// not a number or a time to read. The OpenAPI operations describe it: the
// forms bundle carries this file.
const teamBudgetRevisionSchema = z.string().min(1).max(32);
export const putTeamBudgetLimitRequestSchema = teamBudgetLimitSchema
  .extend({
    expected_revision: teamBudgetRevisionSchema.nullable().optional(),
  })
  .strict();
const teamBudgetPartUsageSchema = <T extends z.ZodNumber>(amount: T) =>
  z
    .object({
      spent: amount.meta({
        description: "Charged this month, estimates included.",
      }),
      reserved: amount.meta({
        description: "Held by running calls.",
      }),
      agent_stopped: z.boolean().nullable().meta({
        description:
          "A value of an earlier judgment: spent and reserved together reached `agent_stop_percent` of this part's limit. It gates nothing now. Null: no limit.",
      }),
    })
    .strict();
export const teamBudgetUsageSchema = z
  .object({
    period_start: z.iso.date().meta({
      description:
        "This month's first day in `time_zone`, UTC when that is absent.",
    }),
    time_zone: z.string().min(1).optional().meta({
      description:
        "The installation's budget time zone that cut this month: it starts at 00:00 on the 1st there. Absent from an API older than this field.",
    }),
    agent_stop_percent: z.number().int().min(1).max(100).meta({
      description:
        "The percent of a limit `agent_stopped` is judged against. It gates nothing now.",
    }),
    estimated_call_count: z.number().int().nonnegative().meta({
      description: "Calls in `spent` charged from an estimate.",
    }),
    cost_usd: teamBudgetPartUsageSchema(z.number().nonnegative()),
    tokens: teamBudgetPartUsageSchema(z.number().int().nonnegative()),
  })
  .strict();
const teamBudgetLimitBaseSchema = z
  .object({
    team_id: teamIdSchema,
    limit: teamBudgetLimitSchema,
    revision: teamBudgetRevisionSchema.nullable(),
  })
  .strict();
export const teamBudgetLimitResponseSchema = teamBudgetLimitBaseSchema
  .extend({ usage: teamBudgetUsageSchema })
  .strict();
export const putTeamBudgetLimitResponseSchema = teamBudgetLimitBaseSchema
  .extend({
    /** Null when the limit already was what was asked: nothing was written. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export const TEAM_SEARCH_MAX_CHARS = 200;
export const listTeamsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(TEAM_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Keeps the teams whose name contains it, ignoring case. `%` and `_` match themselves.",
  }),
});
/**
 * A team lead as every member of the workspace reads it: the name and nothing
 * else. Their email is the member list's.
 */
export const teamLeadSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string().nullable(),
  })
  .strict();

export const teamListItemSchema = teamViewSchema
  .extend({
    leads: z.array(teamLeadSchema).optional().meta({
      description:
        "The team's active leads, earliest added first. Absent from an API older than this field.",
    }),
  })
  .strict();

/** The workspace's teams, by name then id. */
export const listTeamsResponseSchema = pageSchema(teamListItemSchema);

// ---------------------------------------------------------------------------
// Agent admins: people and teams
// ---------------------------------------------------------------------------

export const AGENT_ADMIN_KIND_VALUES = ["users", "teams"] as const;
export const agentAdminKindSchema = z.enum(AGENT_ADMIN_KIND_VALUES);

export const agentAdminParamsSchema = z
  .object({
    id: agentIdSchema,
    kind: agentAdminKindSchema,
    subject_id: z.uuid(),
  })
  .strict();

/** A person or a team, never both. */
export const addAgentAdminRequestSchema = z
  .object({
    user_id: userIdSchema.optional(),
    team_id: teamIdSchema.optional(),
  })
  .strict()
  .refine(
    (body) => (body.user_id === undefined) !== (body.team_id === undefined),
    {
      message: "name exactly one of user_id and team_id",
    },
  );

const teamAdminNamesSchema = z.array(z.string().nullable()).meta({
  description:
    "The display names of the team's active members who administer the agent through it; null for one who set no name. Names only, and a disabled member is left out.",
});

export const agentAdminsViewSchema = z
  .object({
    users: z.array(
      z
        .object({
          user_id: userIdSchema,
          email: z.string(),
          display_name: z.string().nullable(),
          created_by: userIdSchema.nullable(),
          created_at: timestampSchema,
        })
        .strict(),
    ),
    teams: z.array(
      z
        .object({
          team_id: teamIdSchema,
          name: teamNameSchema,
          member_names: teamAdminNamesSchema.optional(),
          created_by: userIdSchema.nullable(),
          created_at: timestampSchema,
        })
        .strict(),
    ),
    managing_team: z
      .object({
        team_id: teamIdSchema,
        name: teamNameSchema,
        member_names: teamAdminNamesSchema,
      })
      .strict()
      .optional()
      .meta({
        description:
          "The agent's managing team and who administers the agent through it. In the holding team for agents that had none, only its leads do. Absent from a server older than the field.",
      }),
  })
  .strict();

export const agentAdminChangeResponseSchema = z
  .object({
    admins: agentAdminsViewSchema,
    /** Null when the agent's admins already were what was asked. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/** The agents the caller administers now, directly or through a team. */
export const listAdministeredAgentsResponseSchema = z
  .object({ items: z.array(agentSchema).max(TEAM_LIST_LIMIT) })
  .strict();

/**
 * The agent's managing team. Null is refused: an agent always has one, and
 * this changes which. What `keep` does not name is cut, all of it without one.
 */
export const setAgentManagingTeamRequestSchema = z
  .object({ team_id: teamIdSchema, keep: managingTeamKeepSchema.optional() })
  .strict();
export const setAgentManagingTeamResponseSchema = z
  .object({
    agent: agentSchema,
    /** Null when the agent already had that team. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/** How many agents GET /v1/ownerless-agents returns at most. */
export const OWNERLESS_AGENTS_LIMIT = 100;

/**
 * Why no one administers the agent: no admin row at all, or admin rows
 * that name only disabled people and teams with no active member.
 */
export const OWNERLESS_REASON_VALUES = ["no_admin", "admins_inactive"] as const;

/**
 * `details.reason_code` of 409 ADMIN_SUBJECT_INACTIVE: the person is
 * disabled, the team is deleted, or no active member is in the team.
 */
export const ADMIN_SUBJECT_INACTIVE_REASON_VALUES = [
  "user_disabled",
  "team_archived",
  "team_no_active_member",
] as const;

/**
 * The workspace's agents no one administers now, earliest `ownerless_since`
 * first and those not yet marked last.
 */
export const listOwnerlessAgentsResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            agent: agentSchema,
            reason: z.enum(OWNERLESS_REASON_VALUES),
          })
          .strict(),
      )
      .max(OWNERLESS_AGENTS_LIMIT),
    /** Every such agent, also those past the limit. */
    count: z.number().int().nonnegative(),
  })
  .strict();

export const assignOwnerlessAgentAdminResponseSchema = z
  .object({
    agent: agentSchema,
    admins: agentAdminsViewSchema,
    receipt_id: receiptIdSchema,
  })
  .strict();

/**
 * The teams the caller belongs to now, with the caller's role in each. Names
 * only: who else is in a team is GET /v1/teams/{team_id}.
 */
export const listMyTeamsQuerySchema = paginationQuerySchema;
export const listMyTeamsResponseSchema = pageSchema(
  z
    .object({
      id: teamIdSchema,
      name: teamNameSchema,
      role: teamMemberRoleSchema,
    })
    .strict(),
).extend({
  /**
   * The workspace's active admins by display name, so a member knows whom to
   * ask. Absent from a server that does not send them.
   */
  workspace_admins: z
    .array(
      z
        .object({
          display_name: z.string().nullable(),
          primary_owner: z.boolean(),
        })
        .strict(),
    )
    .exactOptional(),
});

export type TeamView = z.infer<typeof teamViewSchema>;
export type TeamListItem = z.infer<typeof teamListItemSchema>;
export type TeamDetail = z.infer<typeof teamDetailSchema>;
export type TeamPublicDetail = z.infer<typeof teamPublicDetailSchema>;
export type GetTeamResponse = z.infer<typeof getTeamResponseSchema>;
export type CreateTeamRequest = z.infer<typeof createTeamRequestSchema>;
export type UpdateTeamRequest = z.infer<typeof updateTeamRequestSchema>;
export type SetTeamManagingChannelRequest = z.infer<
  typeof setTeamManagingChannelRequestSchema
>;
export type TeamChangeResponse = z.infer<typeof teamChangeResponseSchema>;
export type DeleteTeamResponse = z.infer<typeof deleteTeamResponseSchema>;
export type TeamBudgetLimit = z.infer<typeof teamBudgetLimitSchema>;
export type PutTeamBudgetLimitRequest = z.infer<
  typeof putTeamBudgetLimitRequestSchema
>;
export type TeamBudgetLimitResponse = z.infer<
  typeof teamBudgetLimitResponseSchema
>;
export type TeamBudgetUsage = z.infer<typeof teamBudgetUsageSchema>;
export type PutTeamBudgetLimitResponse = z.infer<
  typeof putTeamBudgetLimitResponseSchema
>;
export type ListTeamsQuery = z.infer<typeof listTeamsQuerySchema>;
export type ListTeamsResponse = z.infer<typeof listTeamsResponseSchema>;
export type AgentAdminKind = z.infer<typeof agentAdminKindSchema>;
export type AgentAdminsView = z.infer<typeof agentAdminsViewSchema>;
export type AgentAdminChangeResponse = z.infer<
  typeof agentAdminChangeResponseSchema
>;
export type ListAdministeredAgentsResponse = z.infer<
  typeof listAdministeredAgentsResponseSchema
>;
export type OwnerlessReason = (typeof OWNERLESS_REASON_VALUES)[number];
export type AdminSubjectInactiveReason =
  (typeof ADMIN_SUBJECT_INACTIVE_REASON_VALUES)[number];
export type ListOwnerlessAgentsResponse = z.infer<
  typeof listOwnerlessAgentsResponseSchema
>;
export type AssignOwnerlessAgentAdminResponse = z.infer<
  typeof assignOwnerlessAgentAdminResponseSchema
>;
export type TeamMemberRole = z.infer<typeof teamMemberRoleSchema>;
export type SetTeamMemberRoleRequest = z.infer<
  typeof setTeamMemberRoleRequestSchema
>;
export type SetAgentManagingTeamRequest = z.infer<
  typeof setAgentManagingTeamRequestSchema
>;
export type SetAgentManagingTeamResponse = z.infer<
  typeof setAgentManagingTeamResponseSchema
>;
export type ListMyTeamsQuery = z.infer<typeof listMyTeamsQuerySchema>;
export type ListMyTeamsResponse = z.infer<typeof listMyTeamsResponseSchema>;
