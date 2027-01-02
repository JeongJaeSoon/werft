import { z } from "zod";
import { authorizationActionSchema } from "../access-control/authorization.ts";
import { AGENT_BUDGET_COST_USD_MAX } from "../domain/budget.ts";
import { costUsdSchema } from "../domain/cost.ts";
import { memoryAccessSchema } from "../domain/memory.ts";
import {
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_SAVE_WARNING_VALUES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
} from "../shared/agent-card.ts";
import { CONVERSATION_INSTRUCTIONS_MAX_BYTES } from "../shared/conversation-bounds.ts";
import {
  agentIdSchema,
  agentReleaseIdSchema,
  agentVersionIdSchema,
  canonicalJsonOfJson,
  INT4_MAX,
  namedPeopleSchema,
  opaqueCursorSchema,
  PAGE_LIMIT_MAX,
  pageSchema,
  paginationQuerySchema,
  photoUrlSchema,
  receiptIdSchema,
  sessionIdSchema,
  sha256HexSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import { providerKindSchema } from "../shared/provider-kind.ts";
import {
  type AgentCard,
  agentCardRequestSchema,
  agentCardSchema,
  mcpServerIdSchema,
} from "./card.ts";
import { agentCharacterSchema } from "./character.ts";
import {
  dockerPolicySchema,
  securityLevelSchema,
  unavailableSecurityLevelSchema,
} from "./isolation.ts";
import {
  agentReleaseSchema,
  releaseLabelSchema,
  unreadableReleaseSchema,
} from "./release.ts";
import { SECRET_LINES_MAX } from "./release-instructions.ts";
import { WERFT_CONFIG_READ_OUTCOMES } from "./werft-config.ts";

export {
  AGENT_DESCRIPTION_MAX_LENGTH,
  AGENT_SAVE_WARNING_VALUES,
  type AgentSaveWarning,
  agentsMdSchema,
  agentsMdWarnings,
  CARD_LEGACY_INSTRUCTIONS_MAX_LENGTH,
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
} from "../shared/agent-card.ts";
export * from "./card.ts";
export {
  CARD_FORBIDDEN_MCP_ISSUE,
  CARD_FORBIDDEN_REMOVED_MESSAGE,
  CARD_FORBIDDEN_SHAPE_ISSUE,
} from "./card-forbidden.ts";
export * from "./character.ts";
export * from "./github-policy.ts";
export * from "./release.ts";
export * from "./release-instructions.ts";

export const AGENT_STATUS_VALUES = ["active", "paused", "archived"] as const;
export const agentStatusSchema = z.enum(AGENT_STATUS_VALUES);

/** `assistant` is the workspace's one assistant; every other agent is `agent`. */
export const AGENT_KIND_VALUES = ["agent", "assistant"] as const;

export const agentSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase kebab-case");

// Postgres text cannot store NUL, so it is refused here rather than at insert.
export const agentDescriptionSchema = z
  .string()
  .max(AGENT_DESCRIPTION_MAX_LENGTH)
  .refine(
    (description) => !description.includes("\u0000"),
    "description must not contain NUL",
  );
/** A description a client sends: the ends trimmed, and empty meaning none. */
const agentDescriptionInputSchema = z
  .string()
  .trim()
  .max(AGENT_DESCRIPTION_MAX_LENGTH)
  .refine(
    (description) => !description.includes("\u0000"),
    "description must not contain NUL",
  )
  .transform((description) => description || null);

export const AGENT_NAME_MAX_LENGTH = 120;
/** A name a client sends: the ends trimmed, whitespace alone refused. */
export const agentNameInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(AGENT_NAME_MAX_LENGTH);

/** `-1` until the first activation, which is why it is not a `revision`. */
export const activationRevisionSchema = z.number().int().min(-1).max(INT4_MAX);

export const agentSchema = z
  .object({
    id: agentIdSchema,
    workspace_id: workspaceIdSchema,
    slug: agentSlugSchema,
    name: z.string().min(1).max(120),
    /**
     * What the agent is for. With `name`, a new session snapshots it into
     * its platform prompt, so a change reaches the sessions started after it.
     */
    description: agentDescriptionSchema.nullable(),
    character: agentCharacterSchema.optional().meta({
      description:
        "The drawing shown beside the agent's name. Every agent has one, chosen or given when it was made. Absent from a server older than the field.",
    }),
    /**
     * The team whose managers manage the agent; its other members use it.
     * Every agent has one.
     */
    managing_team_id: z.uuid(),
    /** The managing team's name, for whoever reads the row, team member or not. */
    managing_team_name: z.string().min(1),
    audience_teams: z.array(z.string()).optional().meta({
      description:
        "The names of the teams whose people see a `workspace` session of the agent: its managing team, then the teams added to it. Absent from a server older than the field.",
    }),
    status: agentStatusSchema,
    emergency_stop: z
      .object({
        stopped_at: timestampSchema,
        /**
         * Null when no person is recorded, and to an agent key. A person who
         * leaves the workspace keeps their user row, so it still names them.
         */
        stopped_by: z
          .object({
            user_id: userIdSchema,
            name: z.string(),
            photo_url: photoUrlSchema,
          })
          .strict()
          .nullable(),
        reason: z.string(),
      })
      .strict()
      .nullable()
      .optional()
      .meta({
        description:
          "Set while the agent is emergency-stopped (POST /v1/agents/{id}/emergency-stop): who stopped it, when and why; its `status` is then `paused`. An agent key reading its own agent (`GET /v1/agents`) gets `stopped_by` null: when and why, not who. Turning it on again (POST /v1/agents/{id}/reenable) clears it. A deleted agent keeps the stop it was deleted under. Null otherwise; absent from a server older than the field.",
      }),
    awaiting_budget: z
      .object({
        owners: z.array(z.string()),
        more_owners: z.number().int().nonnegative(),
      })
      .strict()
      .nullable()
      .optional()
      .meta({
        description:
          "Set while the agent's monthly budget is 0: up to two workspace owners to ask, and how many more there are.",
      }),
    /** The saved settings the agent runs, or null before any activation. */
    // As stored, like the id of settings this build cannot read.
    active_settings_id: z.string().nullable(),
    activation_revision: activationRevisionSchema,
    /**
     * Whether the agent's sessions reach the public package registries (npm,
     * RubyGems, Go) through the egress proxy. Off: every registry request is
     * refused with the reason. Applies at once, not through a release; a new
     * agent starts off.
     */
    packages_enabled: z.boolean(),
    /** The fence the agent's workers run inside; PATCH changes it, no release is made. */
    security_level: securityLevelSchema,
    /** `repository` follows the attached repository's file; `blocked` always wins. PATCH changes it, no release is made. A reader of an older api, which sends none, sees `repository`. */
    docker_policy: dockerPolicySchema.default("repository"),
    /**
     * Whether MCP calls use the agent's own account in every public channel no
     * one set by hand, later ones included; a channel shared with another
     * organization, or with a guest or someone who may be one, never does. PATCH
     * changes it, no release is made.
     */
    agent_account_public_channels: z.boolean(),
    /** One-to-one conversations, on the web and in Slack DMs; applies at once. */
    dm_enabled: z.boolean(),
    /**
     * No one live administers the agent now: no manager of its own, and no
     * live manager of its managing team or of an additional team. Workspace
     * owners do not count.
     */
    without_manager: z.boolean(),
    /**
     * When the agent was first seen with no one to administer it, cleared
     * once someone is. Lags `without_manager` until a reconciler pass reaches it,
     * usually the next one. An ownerless agent keeps starting new sessions.
     */
    without_manager_since: timestampSchema.nullable(),
    created_by: userIdSchema.nullable(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict();

/** Insert-only. `content_sha256` is sha256 over the canonical JSON of the card. */
export const agentVersionSchema = z
  .object({
    id: agentVersionIdSchema,
    agent_id: agentIdSchema,
    version_no: z.number().int().positive(),
    card: agentCardSchema,
    content_sha256: sha256HexSchema,
    created_by: userIdSchema.nullable(),
    created_at: timestampSchema,
  })
  .strict();

export const agentIdParamsSchema = z.object({ id: agentIdSchema });

/**
 * What a card does when it runs: the card without the fields no run reads
 * (`role`, `instructions`, `rules`), with `model` set to the model it runs as. Two
 * saves with the same key change nothing a session sees, whichever card
 * version they were saved as. `agents_md` is in it: an edit to it alone is
 * a new release.
 */
export function behaviorKey(
  card: AgentCard,
  model: string,
  connectionId: string,
): string {
  const {
    role: _role,
    instructions: _instructions,
    rules: _rules,
    ...behavior
  } = card;
  const { tool_policy: policy, ...capabilities } = behavior.capabilities;
  return canonicalJsonOfJson({
    card: {
      ...behavior,
      capabilities: {
        ...capabilities,
        per_tool: policy?.per_tool ?? {},
      },
      model,
    },
    connection_id: connectionId,
  });
}

/**
 * A saved card and connection that is not the active release yet: waiting
 * for its release (`failure` null) or refused (`failure` set).
 */
export const agentDraftSchema = z
  .object({
    version_id: agentVersionIdSchema,
    connection_id: z.string().min(1).max(128),
    failure: z.string().min(1).max(128).nullable(),
  })
  .strict();

/** What a session started now runs with, or would once the draft applies. */
export const behaviorValuesSchema = z
  .object({
    connection_id: z.string().min(1).max(128),
    model: z.string().min(1).max(128),
  })
  .strict();

export const effectiveBehaviorSchema = z
  .object({
    /** Null before the first release. */
    applied: behaviorValuesSchema.nullable(),
    /** Null when nothing is waiting or refused. */
    draft: behaviorValuesSchema.nullable(),
  })
  .strict();

/** Only the result of the last read and the effective Docker flag. */
export const repositoryConfigStatusSchema = z
  .object({
    repository: z.string(),
    read: z
      .object({
        outcome: z.enum(WERFT_CONFIG_READ_OUTCOMES),
        checked_at: timestampSchema,
        commit: z.string().nullable(),
        line: z.number().int().nullable(),
        wrong_name: z.boolean(),
        /** Null if there is no usable config, including a previous one. */
        docker: z.boolean().nullable(),
        /** Names under `env` in the usable config that no session can take. */
        unusable_names: z.array(z.string()).optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type RepositoryConfigStatus = z.infer<
  typeof repositoryConfigStatusSchema
>;

/** What the caller may do to the thing answered, judged as the act itself is. */
export const heldActionsSchema = z.array(authorizationActionSchema);

const olderCursorSchema = (route: string) =>
  opaqueCursorSchema
    .nullable()
    .optional()
    .meta({
      description: `Where ${route} goes on with the older ones; null when there are none. Absent from a server older than the field, which answers them all.`,
    });

/** GET /v1/agents/{id}/versions: newest first. */
export const listAgentVersionsResponseSchema = pageSchema(agentVersionSchema);

/** GET /v1/agents/{id}/settings-history: newest first. */
export const listAgentSettingsHistoryResponseSchema = pageSchema(
  agentReleaseSchema,
).extend({
  /** The card versions `items` are on. */
  versions: z.array(agentVersionSchema),
  /** Those of the page this build cannot read, left out of `items`. */
  unreadable_settings: z.array(unreadableReleaseSchema),
  /** Those who made `items`. */
  people: namedPeopleSchema,
});

export const agentDetailSchema = z
  .object({
    agent: agentSchema,
    actions: heldActionsSchema.optional().meta({
      description:
        "The actions the caller may take on this agent now. A screen offers these and no others; each act is still judged when it is asked for. Absent from a server older than the field.",
    }),
    repository_configs: z.array(repositoryConfigStatusSchema).optional(),
    docker_available: z.boolean().optional(),
    /**
     * The levels a save of `security_level` is refused, weakest first, each
     * with the `reason_code` the refusal carries. The agent's own level may be
     * among them: the agent keeps it. Absent from a server older than the field.
     */
    unavailable_security_levels: z
      .array(unavailableSecurityLevelSchema)
      .optional(),
    /**
     * Whether the installation prepared a gVisor runtime. Without one a
     * `standard` agent's workers run as `reduced` ones do. Absent from a
     * server older than the field.
     */
    standard_runtime_available: z.boolean().optional(),
    /**
     * Oldest first: the newest page of card versions, with those the active
     * settings and the draft are on when they are older.
     */
    versions: z.array(agentVersionSchema),
    versions_next_cursor: olderCursorSchema("GET /v1/agents/{id}/versions"),
    /**
     * Oldest first: the newest page of the settings saved for the agent, with
     * the active ones when they are older. The rows this build reads; the rest
     * are in `unreadable_settings`.
     */
    settings_history: z.array(agentReleaseSchema),
    settings_history_next_cursor: olderCursorSchema(
      "GET /v1/agents/{id}/settings-history",
    ),
    /** Null also while the active settings are among `unreadable_settings`. */
    active_settings: agentReleaseSchema.nullable(),
    unreadable_settings: z.array(unreadableReleaseSchema),
    /** Those who made `settings_history`. */
    people: namedPeopleSchema,
    /** Bumped by every intent to change what the agent does. */
    behavior_revision: z.number().int().min(0).max(INT4_MAX),
    draft: agentDraftSchema.nullable(),
    effective_behavior: effectiveBehaviorSchema,
  })
  .strict();

export const RELEASE_STATUS_VALUES = [
  "applied",
  "saved",
  "failed",
  "unchanged",
  "superseded",
] as const;
export const releaseStatusSchema = z.enum(RELEASE_STATUS_VALUES);

/**
 * How a save ended for the settings it asked for. `superseded` is not a
 * failure: a newer save took over and this one changed nothing. `saved` is
 * a save sent with `activate: false`: its settings were made and not
 * activated, and the agent's draft holds them.
 */
export const settingsSaveSchema = z
  .object({
    status: releaseStatusSchema,
    reason: z.string().min(1).max(128).nullable(),
    settings_id: agentReleaseIdSchema.nullable(),
    /** The version this save wrote or resolved to; null when it sent no card. */
    version_id: agentVersionIdSchema.nullable(),
  })
  .strict();

export const saveAgentResponseSchema = agentDetailSchema
  .extend({
    settings_save: settingsSaveSchema,
    warnings: z
      .array(z.enum(AGENT_SAVE_WARNING_VALUES))
      .min(1)
      .optional()
      .meta({
        description: `What the save stored but warns about; absent when nothing is. \`agents_md_long\`: the card sent has \`agents_md\` longer than ${REPOSITORY_INSTRUCTIONS_WARN_LENGTH} characters, which every run of the agent pays for. \`agents_md_past_conversation_turn\`: the card's \`agents_md\` is too long for a conversation turn (${CONVERSATION_INSTRUCTIONS_MAX_BYTES} bytes as JSON text, about ${CONVERSATION_INSTRUCTIONS_MAX_BYTES / 3} characters in Korean or Japanese), so the agent answers in conversations without it. Its work sessions still read it whole. \`agents_md_secret_lines\`: some lines of the card's \`agents_md\` look like a secret, listed in \`agents_md_secret_lines\`. Absent from a server older than the field.`,
      }),
    agents_md_secret_lines: z
      .array(z.number().int().positive())
      .min(1)
      .max(SECRET_LINES_MAX)
      .optional()
      .meta({
        description: `The line numbers (counting from 1) of the card's \`agents_md\` that look like a secret, such as an API token, a password after its name or a login in a URL. Only the first ${SECRET_LINES_MAX} are listed. The save still stores them, so move the secret to a connection's settings and save again. Only numbers are sent, never the lines. Present exactly when \`warnings\` holds \`agents_md_secret_lines\`.`,
      }),
  })
  .strict();

export const deleteAgentResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();
export type DeleteAgentResponse = z.infer<typeof deleteAgentResponseSchema>;
/** How much of a version's instructions a list summary carries. */
export const AGENT_SUMMARY_INSTRUCTIONS_MAX = 300;
export const AGENT_SLACK_ACTION_VALUES = [
  "events_failed",
  "events_unverified",
  "install",
  "reinstall",
  "home_unset",
  "channel_pending",
  "managing_channel_unset",
  "managing_channel_invite_needed",
] as const;
export type AgentSlackAction = (typeof AGENT_SLACK_ACTION_VALUES)[number];

/** Where people reach an agent, as the agent list shows it. */
export const AGENT_CHANNEL_VALUES = ["slack", "github"] as const;
export type AgentChannel = (typeof AGENT_CHANNEL_VALUES)[number];

/**
 * What a list shows of an agent beyond its row, read in one go for the page
 * so a list of cards does not ask once per agent. Only with
 * `include=summary`; without it the items are `agentSchema` and `activation`.
 */
export const agentSummarySchema = z
  .object({
    /** The version people talk to, or the newest draft before any release. */
    version: z
      .object({
        version_no: z.number().int().positive(),
        /** Null for a card without one; the agent's `description` replaces it. */
        role: z.string().min(1).max(200).nullable(),
        /**
         * The first AGENT_SUMMARY_INSTRUCTIONS_MAX characters of `agents_md`,
         * else of a legacy `instructions`, or null.
         */
        instructions: z
          .string()
          .min(1)
          .max(AGENT_SUMMARY_INSTRUCTIONS_MAX)
          .nullable(),
        mcp_servers: z.array(mcpServerIdSchema),
      })
      .strict(),
    /** The active settings' connection, or null before any activation. */
    connection_id: z.string().min(1).max(128).nullable(),
    /** The active settings', or null before any activation. */
    settings_label: releaseLabelSchema.nullable(),
    /**
     * The model the active settings run, or null before any activation. A
     * screen compares it with its connection's model list to warn when the
     * model has left it.
     */
    settings_model: z.string().min(1).nullable(),
    /**
     * The model the newest draft names while no settings are active, else
     * null. Absent from a server older than the field.
     */
    draft_model: z.string().min(1).nullable().optional(),
    /** Named agent managers by display name (null for one who has none), then additional teams by name. */
    managers: z.array(z.string().nullable()),
    /**
     * The agent's sessions the caller can see, by the status
     * GET /v1/sessions shows them in.
     */
    needs_input_count: z.number().int().nonnegative(),
    running_count: z.number().int().nonnegative(),
    /**
     * Of the agent's sessions the caller can see, those with no turn open
     * whose last one left work running. Absent from a server older than the
     * field.
     */
    background_count: z.number().int().nonnegative().optional(),
    /**
     * Of the agent's sessions the caller can see, those paused on a request
     * the clock parked that no one has answered yet.
     */
    parked_wait_count: z.number().int().nonnegative(),
    // Absent from a server older than them. The cost sums the sessions created
    // in the last FLEET_COST_DAYS UTC days, today's too, whose cost the caller is
    // told, and is absent when they see some and are told none; the task is the
    // newest running or needing input; the count, requests the caller may answer.
    cost_usd: costUsdSchema.optional(),
    current_task: z
      .object({ session_id: sessionIdSchema, title: z.string().nullable() })
      .strict()
      .nullable()
      .optional(),
    awaiting_me_count: z.number().int().nonnegative().optional(),
    /**
     * Of the agent's sessions the caller can see, all of them whatever their
     * status, as `GET /v1/sessions?agent_id=` lists them to its end. Absent
     * from a server older than the field.
     */
    session_count: z.number().int().nonnegative().optional(),
    /**
     * What the agent is connected to: its Slack channels in use (`ready`, not
     * a DM) and, while its GitHub switch is on, the repositories its settings
     * name. Absent from a server older than the field.
     */
    connection_counts: z
      .object({
        slack_channels: z.number().int().nonnegative(),
        github_repositories: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
    /** The agent's routines that are not deleted. Absent from a server older than the field. */
    routine_count: z.number().int().nonnegative().optional(),
    awaiting_me_more: z.boolean().optional().meta({
      description:
        "True when this page's agents had more open requests than the oldest ones `awaiting_me_count` judges, so any agent's count may be short. Absent from a server older than the field.",
    }),
    /**
     * The first thing the agent's Slack page asks a person to do, or null
     * when it asks nothing (no app, or one that is set up). Not installed:
     * the app was made but never installed, or its bot was disconnected or
     * uninstalled. Installed, in order: Slack has not checked the events
     * Request URL sent, the bot has no home channel, Slack refused the URL.
     * `channel_pending` is no longer sent (`pending_channel_count` counts
     * those channels); an older server sent it last in that order.
     * `managing_channel_unset` comes after those: the agent is live and its
     * managing team has no Slack channel for its announcements yet.
     * `managing_channel_invite_needed` replaces it once the team has one and
     * the agent's app cannot join it: a person must `/invite` the app.
     */
    slack_action: z.enum(AGENT_SLACK_ACTION_VALUES).nullable(),
    /**
     * The agent's private channels waiting for approval while its Slack app
     * is installed, counted only for a caller who may approve them (one of
     * the agent's managers, `binding.approve`) and 0 for anyone else. Apart
     * from `slack_action`, so a setup step left does not hide them.
     */
    pending_channel_count: z.number().int().nonnegative(),
    // As stored, not narrowed to the runtimes this build runs: one stored
    // value it no longer knows would fail the whole list.
    engine: z.string().min(1).nullable().meta({
      description:
        "The runtime kind the active settings run, as stored, or null when the agent has no active settings. Settings an older server made may name a kind this server no longer runs: show it as unsupported. This server runs nothing on such settings.",
    }),
    /**
     * Where people reach the agent, in this order: `slack` once its Slack app
     * is installed (setup steps may remain; `slack_action` names them),
     * `github` while its GitHub switch is on and it has a repository.
     */
    channels: z.array(z.enum(AGENT_CHANNEL_VALUES)),
  })
  .strict();

/**
 * Which `GET /v1/agents/counts` bucket the agent is in: `active` (status
 * `active` with an `active_settings_id`: people can talk to it), `draft`
 * (not archived, no `active_settings_id` yet), or `inactive` (everything
 * else: paused with active settings, or archived). Clients read a value they do
 * not know as not switched on.
 */
export const AGENT_ACTIVATION_INACTIVE = "inactive";
export const AGENT_ACTIVATION_VALUES = [
  "draft",
  "active",
  AGENT_ACTIVATION_INACTIVE,
] as const;
export const agentActivationSchema = z.enum(AGENT_ACTIVATION_VALUES);
export type AgentActivation = z.infer<typeof agentActivationSchema>;

export function agentActivationOf(
  agent: Pick<Agent, "status" | "active_settings_id">,
): AgentActivation {
  if (agent.status === "active" && agent.active_settings_id !== null)
    return "active";
  if (agent.status !== "archived" && agent.active_settings_id === null)
    return "draft";
  return AGENT_ACTIVATION_INACTIVE;
}

export const agentListItemSchema = agentSchema
  .safeExtend({
    status: agentStatusSchema.meta({
      description:
        "The record's state, as before: a draft that was never switched on is `active` too. Do not read it as switched on; read `activation`.",
    }),
    activation: agentActivationSchema.meta({
      description:
        "Whether people can talk to the agent, by the buckets of `GET /v1/agents/counts`: `active` once settings are active and the agent is not paused (counted in `active`), `draft` before any settings are active (counted in `draft`), `inactive` for a paused agent that has active settings or an archived one (counted in neither). More values may come within v1: read a value you do not know as not switched on.",
    }),
    summary: agentSummarySchema.optional(),
  })
  .strict();

export const AGENT_SEARCH_MAX_CHARS = 200;
export const AGENT_IDS_MAX = PAGE_LIMIT_MAX;
export const listAgentsQuerySchema = paginationQuerySchema.extend({
  include: z.literal("summary").optional(),
  q: z.string().trim().min(1).max(AGENT_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Keeps the agents whose name or slug contains it, ignoring case. `%` and `_` match themselves.",
  }),
  ids: z
    .string()
    .min(1)
    .max(AGENT_IDS_MAX * 37)
    .transform((value) => value.split(","))
    .pipe(z.array(agentIdSchema).min(1).max(AGENT_IDS_MAX))
    .optional()
    .meta({
      description: `Comma-separated agent ids, at most ${AGENT_IDS_MAX}: keeps those of them in the workspace, in the list's order. An id of no agent there is left out.`,
    }),
  connection_id: z.string().min(1).max(128).optional().meta({
    description:
      "Keeps the agents whose active settings run on this provider connection. An agent with no active settings is left out, and so is one whose settings the caller does not read: the connection is one of them.",
  }),
  without_manager: z.literal("true").optional().meta({
    description:
      "Keeps the agents no one live administers now (`without_manager` true).",
  }),
  awaiting_budget: z.literal("true").optional().meta({
    description: "Keeps the agents whose monthly budget is 0.",
  }),
  managing_team_id: z.uuid().optional().meta({
    description:
      "Keeps the agents this team manages (`managing_team_id`). A team of no agent, or of another workspace, gives an empty page.",
  }),
});
export const listAgentsResponseSchema = pageSchema(agentListItemSchema);
/** The repositories whose files turned docker on for agents the reader administers. */
export const listRepositoryDockerNoticesResponseSchema = z.object({
  items: z.array(
    z.object({
      agent_id: z.uuid(),
      agent_name: z.string(),
      repository_id: z.string(),
      notified_at: z.iso.datetime(),
    }),
  ),
});

const agentCountSchema = z.number().int().nonnegative();
export const countAgentsResponseSchema = z.object({
  counts: z
    .object({
      all: agentCountSchema.meta({
        description:
          "How many agents GET /v1/agents lists, read to the last page.",
      }),
      assigned: agentCountSchema.meta({
        description:
          "How many of those the caller administers now, directly or through a team.",
      }),
      active: agentCountSchema.meta({
        description:
          "How many of `all` are `active` with an `active_settings_id`: the agents people can talk to.",
      }),
      draft: agentCountSchema.meta({
        description:
          "How many of `all` are not `archived` and have no `active_settings_id` yet.",
      }),
      inactive: agentCountSchema.meta({
        description:
          "How many of `all` are in neither `active` nor `draft`: paused with an `active_settings_id`, or archived. `active`, `draft` and `inactive` add up to `all`.",
      }),
      without_manager: agentCountSchema.meta({
        description:
          "How many of `all` no one live administers now (`without_manager` true).",
      }),
      awaiting_budget: agentCountSchema.optional().meta({
        description:
          "How many of `all` have a monthly budget of 0. Absent from a server older than the field.",
      }),
      slack_installed: agentCountSchema.meta({
        description:
          "How many of `all`, archived ones aside, have their Slack app installed now, a hand-made app included: those whose summary `channels` has `slack`.",
      }),
    })
    .strict(),
});

const saveActivateSchema = z.boolean().optional().meta({
  description:
    "Whether a save that changes what the agent does activates the settings it makes. Omitted, true. False is for an agent not published yet, one with no active settings, which only its managers and the workspace's owners see: the settings are made but not activated (`settings_save.status: saved`), the agent's draft keeps the change, a preview session (`POST /v1/sessions` with `preview: true`) can try it, and `POST /v1/agents/{id}/activate` publishes it. A published agent runs what is saved, so false answers 400 with `details.reason_code` `agent_published` and nothing is saved.",
});

/** Creates the agent and its first version; nothing is released. */
export const createAgentRequestSchema = z
  .object({
    slug: agentSlugSchema,
    name: agentNameInputSchema,
    description: agentDescriptionInputSchema
      .transform((description) => description ?? undefined)
      .optional(),
    character: agentCharacterSchema.optional().meta({
      description:
        "Left out, the agent gets a kind the workspace's other agents use least.",
    }),
    /** Owners name any live team; anyone else only a team they are in. */
    managing_team_id: z.uuid({
      error: (issue) =>
        issue.input === undefined ? "managing_team_id is required" : undefined,
    }),
    card: agentCardRequestSchema,
    /**
     * The provider connection the first release runs on. With it the save
     * makes and activates that release; without it the agent stays a draft.
     */
    connection_id: z.string().min(1).max(128).optional(),
    activate: saveActivateSchema,
    monthly_budget_usd: z
      .number()
      .nonnegative()
      .max(AGENT_BUDGET_COST_USD_MAX)
      .optional()
      .meta({
        description:
          "USD a month, to six decimals. Only a workspace owner may send it. Left out, it is 0.",
      }),
    memory_access: memoryAccessSchema.optional().meta({
      description:
        "Its memory setting. Left out, it is `read_write`. A turn takes the lower of this and the workspace's ceiling, so one above the ceiling is kept and not refused.",
    }),
  })
  .strict();
/**
 * A `card` adds a version unless it equals one the agent already has;
 * `name`, `description` and `character` change the row only. A card or a connection
 * changes what the agent does: the save then makes a release of it and
 * activates it, unless it equals what the agent already runs (`unchanged`).
 * A connection alone re-saves the card the agent runs now.
 */
export const updateAgentRequestSchema = z
  .object({
    name: agentNameInputSchema.optional(),
    description: agentDescriptionInputSchema.nullable().optional(),
    character: agentCharacterSchema.optional(),
    /** Changes the row only, at once; no release is made. */
    packages_enabled: z.boolean().optional(),
    /** Row only, no release. `highest` is refused where the installation has no runtime for it (`isolation_level_unavailable`) unless it is the agent's own; a level below the installation's lowest is refused first (`isolation_level_below_lowest`), with the same exception. */
    security_level: securityLevelSchema.optional(),
    /** Row only, no release. `blocked` stops Docker for the agent whatever its repository's file says. */
    docker_policy: dockerPolicySchema.optional(),
    /** Row only, no release. A channel's own `agent_account` wins over it. */
    agent_account_public_channels: z.boolean().optional(),
    card: agentCardRequestSchema.optional(),
    /** Absent: the connection the agent's draft names, else the one it runs on. */
    connection_id: z.string().min(1).max(128).optional(),
    activate: saveActivateSchema,
    expected_revisions: z
      .object({
        behavior_revision: z.number().int().min(0),
        activation_revision: z.number().int().min(-1),
      })
      .strict()
      .optional()
      .meta({
        description:
          "The agent's `behavior_revision` and `activation_revision` as they were read when the edit began. The save is 409 when either has moved. A `card` or `connection_id` without this is taken only when it is what is saved already.",
      }),
  })
  .strict()
  .refine(
    ({ expected_revisions: _seen, ...patch }) => Object.keys(patch).length > 0,
    "at least one field is required",
  );

export const createAgentReleaseRequestSchema = z
  .object({
    version_id: agentVersionIdSchema,
    connection_id: z.string().min(1).max(128),
  })
  .strict();
/** `created: false` when the same content was saved before. */
export const createAgentReleaseResponseSchema = z
  .object({
    settings: agentReleaseSchema,
    created: z.boolean(),
  })
  .strict();

/** CAS: a stale `expected_revision` answers 409 REVISION_CONFLICT. */
export const activateAgentRequestSchema = z
  .object({
    settings_id: agentReleaseIdSchema,
    expected_revision: activationRevisionSchema,
  })
  .strict();
/** `receipt_id` is null when the settings were already active (a no-op). */
export const activateAgentResponseSchema = z
  .object({
    active_settings_id: agentReleaseIdSchema,
    previous_settings_id: agentReleaseIdSchema.nullable(),
    activation_revision: activationRevisionSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

/**
 * GET /v1/connections: the provider connections an agent release may name,
 * with the models each offers. Only what an editor picks by: the endpoint
 * and the credential stay with the operator.
 */
export const connectionOptionSchema = z
  .object({
    id: z.string().min(1).max(128),
    kind: providerKindSchema,
    /** `none`: calls through it are not billed per token. */
    billing: z.enum(["metered", "none"]),
    models: z.array(z.string().min(1).max(128)),
  })
  .strict();
export const listConnectionOptionsResponseSchema = z
  .object({ items: z.array(connectionOptionSchema) })
  .strict();

export type AgentStatus = z.infer<typeof agentStatusSchema>;
export type Agent = z.infer<typeof agentSchema>;
export type AgentSummary = z.infer<typeof agentSummarySchema>;
export type AgentListItem = z.infer<typeof agentListItemSchema>;
export type AgentVersion = z.infer<typeof agentVersionSchema>;
export {
  releaseJudgmentModel,
  releaseModel,
  releaseTurnModel,
} from "./release-model.ts";
export type CreateAgentRequest = z.infer<typeof createAgentRequestSchema>;
export type UpdateAgentRequest = z.infer<typeof updateAgentRequestSchema>;
export type AgentDetail = z.infer<typeof agentDetailSchema>;
export type ListAgentVersionsResponse = z.infer<
  typeof listAgentVersionsResponseSchema
>;
export type ListAgentSettingsHistoryResponse = z.infer<
  typeof listAgentSettingsHistoryResponseSchema
>;
export type BehaviorValues = z.infer<typeof behaviorValuesSchema>;
export type SettingsSave = z.infer<typeof settingsSaveSchema>;
export type SaveAgentResponse = z.infer<typeof saveAgentResponseSchema>;
export type ListAgentsQuery = z.infer<typeof listAgentsQuerySchema>;
export type ListAgentsResponse = z.infer<typeof listAgentsResponseSchema>;
export type ListRepositoryDockerNoticesResponse = z.infer<
  typeof listRepositoryDockerNoticesResponseSchema
>;
export type CountAgentsResponse = z.infer<typeof countAgentsResponseSchema>;
export type CreateAgentReleaseRequest = z.infer<
  typeof createAgentReleaseRequestSchema
>;
export type CreateAgentReleaseResponse = z.infer<
  typeof createAgentReleaseResponseSchema
>;
export type ActivateAgentRequest = z.infer<typeof activateAgentRequestSchema>;
export type ActivateAgentResponse = z.infer<typeof activateAgentResponseSchema>;
export type ConnectionOption = z.infer<typeof connectionOptionSchema>;
export type ListConnectionOptionsResponse = z.infer<
  typeof listConnectionOptionsResponseSchema
>;
