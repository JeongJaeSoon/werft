import { z } from "zod";

import {
  egressDestinationNetworkSchema,
  egressEntryMethodsSchema,
} from "../api/egress-destinations.ts";
import { timestampSchema, userIdSchema } from "../shared/index.ts";

// teams.ts's own shape: it takes `managingTeamKeepSchema` from here.
const teamIdSchema = z.uuid();

// What moving an agent to another managing team cuts, and what the new team
// looks through afterwards. An agent's own connections, repositories, named
// admins and API keys do not go over by themselves: each is cut unless the
// change names it.

const hostSchema = z
  .object({ host: z.string(), port: z.number().int().positive() })
  .strict();

/**
 * One of the agent's own secrets with the addresses it goes to: never its
 * value. `fields` hold what registering it again takes.
 */
export const agentOwnSecretSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    hosts: z.array(hostSchema),
    fields: z.array(
      z
        .object({
          field_no: z.number().int().positive(),
          env_name: z.string(),
          placement: z.enum(["bearer", "header", "basic_password", "query"]),
          param_name: z.string().nullable(),
          fake_prefix: z.string(),
          fake_length: z.number().int().positive().nullable(),
        })
        .strict(),
    ),
    methods: egressEntryMethodsSchema,
    path_patterns: z.array(z.string()),
    updated_at: timestampSchema,
    updated_by: z.uuid().nullable(),
  })
  .strict();

/** An address allowed for this agent alone, with no secret of its own. */
export const agentOwnAddressSchema = z
  .object({
    id: z.uuid(),
    host: z.string(),
    port: z.number().int().positive(),
    network: egressDestinationNetworkSchema.nullable(),
    methods: egressEntryMethodsSchema,
    path_patterns: z.array(z.string()),
  })
  .strict();

/** An MCP server the agent is connected to with an account of its own. */
export const agentOwnMcpConnectionSchema = z
  .object({ server_id: z.uuid(), name: z.string() })
  .strict();

/** A repository the agent's GitHub settings turn on; `name` is `owner/name`. */
export const agentOwnRepositorySchema = z
  .object({ id: z.string(), name: z.string() })
  .strict();

export const agentOwnConnectionsSchema = z
  .object({
    secrets: z.array(agentOwnSecretSchema),
    addresses: z.array(agentOwnAddressSchema),
    mcp_servers: z.array(agentOwnMcpConnectionSchema),
    repositories: z.array(agentOwnRepositorySchema),
  })
  .strict();
export type AgentOwnConnections = z.infer<typeof agentOwnConnectionsSchema>;

export const previewManagingTeamChangeQuerySchema = z
  .object({ team_id: teamIdSchema })
  .strict();

const namedTeamSchema = z
  .object({ team_id: teamIdSchema, name: z.string() })
  .strict();

/**
 * What changing the managing team to `to` would do now. Nothing is held: what
 * is added after this is read is cut too.
 */
export const managingTeamChangePreviewSchema = z
  .object({
    from: namedTeamSchema,
    to: namedTeamSchema
      .extend({ member_count: z.number().int().nonnegative() })
      .strict(),
    connections: agentOwnConnectionsSchema,
    /** Routines that are on, which the change pauses. */
    routines_on: z.number().int().nonnegative(),
    /** Approvals and questions waiting for an answer, which it cancels. */
    waiting_requests: z.number().int().nonnegative(),
    /**
     * Named admins who would stop being admins. People of the new team, and
     * the new team itself, are left out: they manage the agent through it.
     */
    admins: z
      .object({
        users: z.array(
          z
            .object({
              user_id: userIdSchema,
              name: z.string(),
              team_names: z.array(z.string()),
            })
            .strict(),
        ),
        teams: z.array(
          namedTeamSchema
            .extend({ member_count: z.number().int().nonnegative() })
            .strict(),
        ),
      })
      .strict(),
    api_keys: z.array(
      z
        .object({
          id: z.uuid(),
          name: z.string().nullable(),
          created_by_name: z.string().nullable(),
          last_used_at: timestampSchema.nullable(),
        })
        .strict(),
    ),
    /** Whether the people of the team it leaves may still use the agent. */
    from_team_may_use: z.boolean(),
    /** Files in the memory the new team would read. */
    memory_file_count: z.number().int().nonnegative(),
  })
  .strict();
export type ManagingTeamChangePreview = z.infer<
  typeof managingTeamChangePreviewSchema
>;

const kept = <T extends z.ZodType>(id: T) => z.array(id).optional();

/**
 * What goes over with the agent. Anything not named here is cut, a list left
 * out cutting all of its kind. An id that is no longer there is passed over.
 */
export const managingTeamKeepSchema = z
  .object({
    secret_ids: kept(z.uuid()),
    address_ids: kept(z.uuid()),
    mcp_server_ids: kept(z.uuid()),
    repository_ids: kept(z.string().min(1)),
    admin_user_ids: kept(userIdSchema),
    admin_team_ids: kept(teamIdSchema),
    api_key_ids: kept(z.uuid()),
  })
  .strict();
export type ManagingTeamKeep = z.infer<typeof managingTeamKeepSchema>;

/** A part of the review that is gone through on its own. */
export const MANAGING_TEAM_REVIEW_PARTS = [
  "connections",
  "repositories",
  "routines",
  "api_keys",
] as const;
export const managingTeamReviewPartSchema = z.enum(MANAGING_TEAM_REVIEW_PARTS);
export type ManagingTeamReviewPart = z.infer<
  typeof managingTeamReviewPartSchema
>;

/**
 * The last change of the managing team, as the people who manage the agent now
 * see it. `cut` holds only what is still cut: one connected again leaves it.
 */
export const managingTeamReviewSchema = z
  .object({
    from: namedTeamSchema,
    to: namedTeamSchema,
    changed_at: timestampSchema,
    cut: agentOwnConnectionsSchema,
    /** Of the routines it paused, those not turned on again or deleted. */
    paused_routine_count: z.number().int().nonnegative(),
    removed_admins: z.array(z.string()),
    revoked_api_key_count: z.number().int().nonnegative(),
    cancelled_request_count: z.number().int().nonnegative(),
    /** Live keys made before the change that no one chose to keep. */
    earlier_api_key_count: z.number().int().nonnegative(),
    /** The parts nobody has gone through yet; empty once all are. */
    to_review: z.array(managingTeamReviewPartSchema),
  })
  .strict();
export type ManagingTeamReview = z.infer<typeof managingTeamReviewSchema>;

export const getManagingTeamReviewResponseSchema = z
  .object({ review: managingTeamReviewSchema.nullable() })
  .strict();
export type GetManagingTeamReviewResponse = z.infer<
  typeof getManagingTeamReviewResponseSchema
>;

export const reviewManagingTeamChangeRequestSchema = z
  .object({
    part: managingTeamReviewPartSchema,
    /** The `changed_at` that was shown; a later change is reviewed anew. */
    changed_at: timestampSchema,
  })
  .strict();
export type ReviewManagingTeamChangeRequest = z.infer<
  typeof reviewManagingTeamChangeRequestSchema
>;
