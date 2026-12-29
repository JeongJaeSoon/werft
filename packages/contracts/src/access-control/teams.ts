import { z } from "zod";

import { agentSchema } from "../agents/agents.ts";
import {
  agentIdSchema,
  pageSchema,
  paginationQuerySchema,
  photoUrlSchema,
  receiptIdSchema,
  TEAM_SLACK_CHANNEL_ID,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";

// Teams: a group of people in a workspace. Naming a team an
// agent's manager makes every member of it one. Every member of the workspace
// reads which teams there are and who is in them; only a workspace owner
// changes a team (`team.manage`), and a person added joins at once.

/** How many agents GET /v1/administered-agents returns at most. */
export const TEAM_LIST_LIMIT = 200;

export const teamIdSchema = z.uuid();

/**
 * A `lead` administers every agent the team manages; a `member` does not.
 * Only owners set it (`team.manage`).
 */
export const TEAM_MEMBER_ROLE_VALUES = ["lead", "member"] as const;
export const teamMemberRoleSchema = z.enum(TEAM_MEMBER_ROLE_VALUES);
export const TEAM_NAME_MAX = 100;
export const teamNameSchema = z.string().trim().min(1).max(TEAM_NAME_MAX);

export const teamIdParamsSchema = z.object({ team_id: teamIdSchema }).strict();
export const teamMemberParamsSchema = z
  .object({ team_id: teamIdSchema, user_id: userIdSchema })
  .strict();

/** A saved managing channel: ids shorter than one named now were taken before. */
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

/** The whole team to an owner and to its own members; the public one to the rest. */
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
  .object({ channel_id: z.string().regex(TEAM_SLACK_CHANNEL_ID).nullable() })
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

export const TEAM_SEARCH_MAX_CHARS = 200;
export const listTeamsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(TEAM_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Keeps the teams whose name contains it, ignoring case. `%` and `_` match themselves.",
  }),
});
/**
 * A team lead as every member of the workspace reads it: the name and photo,
 * and nothing else. Their email is the member list's.
 */
export const teamLeadSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string().nullable(),
    photo_url: photoUrlSchema,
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
export const listTeamsResponseSchema = pageSchema(teamListItemSchema)
  .extend({
    total: z.number().int().nonnegative().optional().meta({
      description:
        "How many teams match, over every page. Absent from a server older than the field.",
    }),
  })
  .strict();

// ---------------------------------------------------------------------------
// Agent managers: people and teams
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
    "The display names of the active people in the team who administer the agent through it; null for one who set no name. Names only, and a disabled member is left out.",
});

export const agentAdminsViewSchema = z
  .object({
    users: z.array(
      z
        .object({
          user_id: userIdSchema,
          email: z.string(),
          display_name: z.string().nullable(),
          photo_url: photoUrlSchema,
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
    /** Null when the agent's managers already were what was asked. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/** The agents the caller administers now, directly or through a team. */
export const listAdministeredAgentsResponseSchema = z
  .object({ items: z.array(agentSchema).max(TEAM_LIST_LIMIT) })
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
 * Why no one administers the agent: no manager row at all, or manager rows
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
   * The workspace's active owners by display name, so a member knows whom to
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
export type SetAgentManagingTeamResponse = z.infer<
  typeof setAgentManagingTeamResponseSchema
>;
export type ListMyTeamsQuery = z.infer<typeof listMyTeamsQuerySchema>;
export type ListMyTeamsResponse = z.infer<typeof listMyTeamsResponseSchema>;
