import { z } from "zod";

import { agentSchema, heldActionsSchema } from "../agents/agents.ts";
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

// Teams: a group of people in a workspace. The team
// managers of an agent's managing team, and of a team added to it, manage the
// agent. Every member of the workspace reads which teams there are and who is
// in them; an owner changes any team (`team.manage`), a team manager their own
// (`team.members.manage`), and a person added joins at once.

/** How many agents GET /v1/assigned-agents returns at most. */
export const TEAM_LIST_LIMIT = 200;

export const teamIdSchema = z.uuid();

/** A `manager` manages the team and its agents; a `member` manages neither. */
export const TEAM_MEMBER_ROLE_VALUES = ["manager", "member"] as const;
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
          "The Slack channel where the announcements of the agents this team manages go; null until one is named. Absent, with `managing_slack_channel` in its place, where the caller may not see the channel: a private one they are not in, or one Slack could not say anything of. Also absent from an API older than this field.",
      }),
    managing_slack_channel: z
      .object({
        name: z.string().min(1).max(255).nullable(),
        is_private: z.boolean().nullable(),
      })
      .strict()
      .nullable()
      .optional()
      .meta({
        description:
          "The same channel by name; null until one is named. `name` is null for a private channel the caller is not in, and `is_private` too where Slack could not say what the channel is. Absent from an API older than this field.",
      }),
  })
  .strict();

export const teamMemberViewSchema = z
  .object({
    user_id: userIdSchema,
    email: z.string().optional().meta({
      description:
        "Only for those who read the member list (`member.manage`); absent for anyone else.",
    }),
    display_name: z.string().nullable(),
    photo_url: photoUrlSchema,
    role: teamMemberRoleSchema,
    added_by: userIdSchema.nullable(),
    added_at: timestampSchema,
    /** The person's workspace membership state, as in the members list: null while active. */
    disabled_at: timestampSchema.nullable(),
  })
  .strict();

const teamActionsSchema = heldActionsSchema.optional().meta({
  description:
    "The actions the caller may take on this team now. A screen offers these and no others; each act is still judged when it is asked for. Absent from a server older than the field.",
});

export const teamDetailSchema = teamViewSchema
  .extend({
    actions: teamActionsSchema,
    has_assignment: z.boolean().optional().meta({
      description:
        "Whether the workspace's permissions give this team a role or a permission of its own. Only a workspace owner then adds or removes its people. Told to those who hold `team.members.manage`.",
    }),
    members: z.array(teamMemberViewSchema),
  })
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
  .extend({
    actions: teamActionsSchema,
    members: z.array(teamMemberPublicViewSchema),
  })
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
  .object({
    user_id: userIdSchema,
    /** Left out: `member`. */
    role: teamMemberRoleSchema.optional(),
  })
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

/** `reason_code` of the 403 to a team manager who adds or removes someone there. */
export const TEAM_HAS_ASSIGNMENT = "team_has_assignment";

export const TEAM_SEARCH_MAX_CHARS = 200;
export const listTeamsQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(TEAM_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Keeps the teams whose name contains it, ignoring case. `%` and `_` match themselves.",
  }),
});
/**
 * A team manager as every member of the workspace reads it: the name and photo,
 * and nothing else. Their email is the member list's.
 */
export const teamManagerSchema = z
  .object({
    user_id: userIdSchema,
    display_name: z.string().nullable(),
    photo_url: photoUrlSchema,
  })
  .strict();

export const teamListItemSchema = teamViewSchema
  .extend({
    managers: z.array(teamManagerSchema).optional().meta({
      description:
        "The team's active team managers, earliest added first. Absent from an API older than this field.",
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

export const listMemberCandidatesQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(TEAM_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Keeps the people whose display name contains it, ignoring case. `%` and `_` match themselves. An email matches no one.",
  }),
});
/** Active members one may pick from: a name and a photo, and never an email. */
export const listMemberCandidatesResponseSchema = pageSchema(
  z
    .object({
      user_id: userIdSchema,
      display_name: z.string().nullable(),
      photo_url: photoUrlSchema,
    })
    .strict(),
).strict();
export type ListMemberCandidatesQuery = z.infer<
  typeof listMemberCandidatesQuerySchema
>;
export type ListMemberCandidatesResponse = z.infer<
  typeof listMemberCandidatesResponseSchema
>;

// ---------------------------------------------------------------------------
// Who manages an agent: people named to it, and teams added to it
// ---------------------------------------------------------------------------

export const agentManagerParamsSchema = z
  .object({ id: agentIdSchema, user_id: userIdSchema })
  .strict();
export const agentAdditionalTeamParamsSchema = z
  .object({ id: agentIdSchema, team_id: teamIdSchema })
  .strict();

export const addAgentManagerRequestSchema = z
  .object({ user_id: userIdSchema })
  .strict();
export const addAgentAdditionalTeamRequestSchema = z
  .object({ team_id: teamIdSchema })
  .strict();

/** A person or a team, never both. */
export const assignAgentManagerRequestSchema = z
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

const teamManagerNamesSchema = z.array(z.string().nullable()).meta({
  description:
    "The display names of the team's active team managers; null for one who has no name. Names only, and a disabled person is left out.",
});

export const agentManagersViewSchema = z
  .object({
    managers: z
      .array(
        z
          .object({
            user_id: userIdSchema,
            email: z.string().optional().meta({
              description:
                "Only for those who read the member list (`member.manage`); absent for anyone else.",
            }),
            display_name: z.string().nullable(),
            photo_url: photoUrlSchema,
            created_by: userIdSchema.nullable(),
            created_at: timestampSchema,
          })
          .strict(),
      )
      .meta({
        description:
          "The people named agent managers of this agent, and only they. The team managers of its managing team and of its additional teams manage it too; GET /v1/agents/{id}/additional-teams names them.",
      }),
  })
  .strict();

export const agentAdditionalTeamsViewSchema = z
  .object({
    managing_team: z
      .object({
        team_id: teamIdSchema,
        name: teamNameSchema,
        manager_names: teamManagerNamesSchema,
      })
      .strict()
      .meta({
        description:
          "The agent's managing team, whose team managers manage the agent.",
      }),
    additional_teams: z.array(
      z
        .object({
          team_id: teamIdSchema,
          name: teamNameSchema,
          manager_names: teamManagerNamesSchema,
          created_by: userIdSchema.nullable(),
          created_at: timestampSchema,
        })
        .strict(),
    ),
  })
  .strict();

/** `receipt_id` is null when the agent already was what was asked. */
export const agentManagersChangeResponseSchema = agentManagersViewSchema
  .extend({ receipt_id: receiptIdSchema.nullable() })
  .strict();
export const agentAdditionalTeamsChangeResponseSchema =
  agentAdditionalTeamsViewSchema
    .extend({ receipt_id: receiptIdSchema.nullable() })
    .strict();

/** The agents the caller manages or whose managing team they are in. */
export const listAssignedAgentsResponseSchema = z
  .object({
    items: z
      .array(
        agentSchema.extend({
          actions: heldActionsSchema.meta({
            description:
              "The actions the caller may take on this agent now, as GET /v1/agents/{id} answers them.",
          }),
        }),
      )
      .max(TEAM_LIST_LIMIT),
  })
  .strict();

export const setAgentManagingTeamResponseSchema = z
  .object({
    agent: agentSchema,
    /** Null when the agent already had that team. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/** How many agents GET /v1/agents-without-manager returns at most. */
export const AGENTS_WITHOUT_MANAGER_LIMIT = 100;

/**
 * Why no one manages the agent: no manager row at all, or manager rows
 * that name only disabled people and teams with no active member.
 */
export const WITHOUT_MANAGER_REASON_VALUES = [
  "no_manager",
  "managers_inactive",
] as const;

/**
 * `details.reason_code` of 409 MANAGER_SUBJECT_INACTIVE: the person is
 * disabled, the team is deleted, or no active person manages the team.
 */
export const ADMIN_SUBJECT_INACTIVE_REASON_VALUES = [
  "user_disabled",
  "team_archived",
  "team_without_manager",
] as const;

/**
 * The workspace's agents no one manages now, earliest `without_manager_since`
 * first and those not yet marked last.
 */
export const listAgentsWithoutManagerResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            agent: agentSchema,
            reason: z.enum(WITHOUT_MANAGER_REASON_VALUES),
          })
          .strict(),
      )
      .max(AGENTS_WITHOUT_MANAGER_LIMIT),
    /** Every such agent, also those past the limit. */
    count: z.number().int().nonnegative(),
  })
  .strict();

export const assignAgentManagerResponseSchema = z
  .object({
    agent: agentSchema,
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
  owners: z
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
export type AgentManagersView = z.infer<typeof agentManagersViewSchema>;
export type AgentManagersChangeResponse = z.infer<
  typeof agentManagersChangeResponseSchema
>;
export type AgentAdditionalTeamsView = z.infer<
  typeof agentAdditionalTeamsViewSchema
>;
export type AgentAdditionalTeamsChangeResponse = z.infer<
  typeof agentAdditionalTeamsChangeResponseSchema
>;
export type ListAssignedAgentsResponse = z.infer<
  typeof listAssignedAgentsResponseSchema
>;
export type WithoutManagerReason =
  (typeof WITHOUT_MANAGER_REASON_VALUES)[number];
export type AdminSubjectInactiveReason =
  (typeof ADMIN_SUBJECT_INACTIVE_REASON_VALUES)[number];
export type ListAgentsWithoutManagerResponse = z.infer<
  typeof listAgentsWithoutManagerResponseSchema
>;
export type AssignAgentManagerResponse = z.infer<
  typeof assignAgentManagerResponseSchema
>;
export type TeamMemberRole = z.infer<typeof teamMemberRoleSchema>;
export type AddTeamMemberRequest = z.infer<typeof addTeamMemberRequestSchema>;
export type SetTeamMemberRoleRequest = z.infer<
  typeof setTeamMemberRoleRequestSchema
>;
export type SetAgentManagingTeamResponse = z.infer<
  typeof setAgentManagingTeamResponseSchema
>;
export type ListMyTeamsQuery = z.infer<typeof listMyTeamsQuerySchema>;
export type ListMyTeamsResponse = z.infer<typeof listMyTeamsResponseSchema>;
