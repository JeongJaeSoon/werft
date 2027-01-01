import { z } from "zod";

import {
  CHANNEL_HISTORY_DEFAULT_DAYS,
  CHANNEL_HISTORY_DEFAULT_POSTS,
  channelHistoryDaysSchema,
  channelHistoryPostsSchema,
} from "../domain/channel-reads.ts";
import {
  agentIdSchema,
  inviteIdSchema,
  PAGE_LIMIT_MAX,
  pageSchema,
  paginationQuerySchema,
  photoUrlSchema,
  receiptIdSchema,
  timestampSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";
import { PAYLOAD_TOO_LARGE_ISSUE } from "../shared/message-text.ts";
import { EXPECTED, NAMES_ONE, namesOne } from "../shared/setting-change.ts";
import { workspaceRoleSchema } from "./authorization.ts";

export { WORKSPACE_ROLE_VALUES, workspaceRoleSchema } from "./authorization.ts";

/**
 * A domain the web search tool's results are held to or kept from, as the
 * Messages API takes it: no scheme, its subdomains included, an optional
 * path after it.
 */
export const webSearchDomainSchema = z
  .string()
  .trim()
  .max(512)
  .regex(
    /^(?=[^/]{1,253}(?:\/|$))[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?:\/[^\s?#*]*)?$/,
    "must be a lowercase domain without a scheme, such as example.com or example.com/docs",
  );
export const WEB_SEARCH_DOMAINS_MAX = 100;
/**
 * The workspace's one list for the web search tool: `allow` holds results to
 * these domains, `block` keeps them out. It narrows results only; the query
 * still goes to the model provider's search.
 */
export const webSearchDomainsSchema = z
  .object({
    kind: z.enum(["allow", "block"]),
    domains: z.array(webSearchDomainSchema).min(1).max(WEB_SEARCH_DOMAINS_MAX),
  })
  .strict();
export type WebSearchDomains = z.infer<typeof webSearchDomainsSchema>;

export const WORKSPACE_NAME_MAX = 120;
export const workspaceNameSchema = z.string().min(1).max(WORKSPACE_NAME_MAX);
export const workspaceSlugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase kebab-case");
export const emailSchema = z.email().max(254);
/** Where the address is of an account whose own went to a newer one. */
export const FORMER_EMAIL_DOMAIN = "former.invalid";
/** Whether it is such an address, which nobody has and nobody can be given. */
export const isFormerEmail = (email: string): boolean =>
  email.trim().toLowerCase().endsWith(`@${FORMER_EMAIL_DOMAIN}`);
/** An address an account is to be made or opened with. */
export const newEmailSchema = emailSchema.refine(
  (email) => !isFormerEmail(email),
  `must not be at ${FORMER_EMAIL_DOMAIN}`,
);
export const DISPLAY_NAME_MAX = 64;
/** What a stored name reads as; a name written before the trim rule stays readable. */
export const displayNameSchema = z.string().min(1).max(DISPLAY_NAME_MAX);
const NAME_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
// The two joiners stay: emoji and several scripts are written with them.
const NAME_HIDDEN = /(?![\u200C\u200D])[\p{Cf}\p{Cs}]/gu;
const NAME_VISIBLE = /[^\p{Default_Ignorable_Code_Point}\p{White_Space}]/u;
/**
 * Whether a name reads as it is stored: no control character, line break or
 * character that reorders or hides text, so it cannot pass for another name
 * or add a line of its own where it is shown.
 */
export const isPlainDisplayName = (name: string): boolean =>
  name.search(NAME_BREAKS) < 0 &&
  name.search(NAME_HIDDEN) < 0 &&
  NAME_VISIBLE.test(name);
/** A workspace name a client sends: trimmed, and visible text on one line. */
export const workspaceNameInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(WORKSPACE_NAME_MAX)
  .refine(isPlainDisplayName, "must be visible text on one line");
/**
 * A name a client sends: the ends trimmed, then refused unless
 * `isPlainDisplayName` holds.
 */
export const displayNameInputSchema = z
  .string()
  .trim()
  .min(1)
  .max(DISPLAY_NAME_MAX)
  .refine(isPlainDisplayName, "must be visible text on one line");
/**
 * A name derived from a provider's claim or an email address, made to fit
 * what `displayNameInputSchema` takes: hidden characters dropped, line breaks
 * and control characters turned into spaces, trimmed, and cut to
 * `DISPLAY_NAME_MAX` without splitting a surrogate pair. Empty when nothing
 * visible is left.
 */
export function clampDisplayName(name: string): string {
  const cut = name
    .replace(NAME_BREAKS, " ")
    .replace(NAME_HIDDEN, "")
    .trim()
    .slice(0, DISPLAY_NAME_MAX);
  const whole = /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
  return NAME_VISIBLE.test(whole) ? whole.trimEnd() : "";
}

export const PHOTO_CONTENT_TYPE_VALUES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export type PhotoContentType = (typeof PHOTO_CONTENT_TYPE_VALUES)[number];
export const memberPhotoQuerySchema = z
  .object({
    v: z.string().max(64).optional().meta({
      description:
        "The photo's version, as `photo_url` carries it. It only keeps a browser from showing an older photo; the answer is always the current one.",
    }),
  })
  .strict();

/** Emails are compared lower-cased; store what this returns. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const AUDIT_RETENTION_DEFAULT_DAYS = 90;
export const AUDIT_RETENTION_MIN_DAYS = 30;
// The upper bound only keeps a typo from meaning forever.
export const AUDIT_RETENTION_MAX_DAYS = 3650;
export const auditRetentionDaysSchema = z
  .number()
  .int()
  .min(AUDIT_RETENTION_MIN_DAYS)
  .max(AUDIT_RETENTION_MAX_DAYS);

export const ACHIEVEMENT_TRANSCRIPT_VALUES = ["none", "recent"] as const;

const achievementJudgeValues = {
  /** An `openai_decisions` connection; null leaves `luna` rules unjudged. */
  connection_id: z.string().min(1).max(200).nullable(),
  threshold: z.number().min(0).max(1),
  on_evidence: z.boolean(),
  every_n_turns: z.number().int().min(5).max(100).nullable(),
  on_idle: z.boolean(),
  transcript: z.enum(ACHIEVEMENT_TRANSCRIPT_VALUES),
  daily_budget_usd: z.number().nonnegative(),
  max_per_session: z.number().int().positive(),
};
const achievementJudgeFields = {
  connection_id: achievementJudgeValues.connection_id.default(null),
  threshold: achievementJudgeValues.threshold.default(0.9),
  on_evidence: achievementJudgeValues.on_evidence.default(true),
  every_n_turns: achievementJudgeValues.every_n_turns.default(null),
  on_idle: achievementJudgeValues.on_idle.default(false),
  transcript: achievementJudgeValues.transcript.default("recent"),
  daily_budget_usd: achievementJudgeValues.daily_budget_usd.default(1),
  max_per_session: achievementJudgeValues.max_per_session.default(20),
};

/** How the workspace's achievement judge runs. What a write accepts. */
export const achievementJudgeSettingsSchema = z
  .object(achievementJudgeFields)
  .strict();

/**
 * The same fields, for reading what is stored: a key this build does not know
 * (a newer build wrote it) is left out of the result, not refused. A known key
 * with a bad value is still refused.
 */
const storedAchievementJudgeSettingsSchema = z.object(achievementJudgeFields);

const workspaceSettingsFields = (
  judge:
    | typeof achievementJudgeSettingsSchema
    | typeof storedAchievementJudgeSettingsSchema,
) => ({
  dispatch_model: z.string().min(1).max(128).nullable().default(null),
  kill_switch: z.boolean().default(false),
  daily_cost_limit_usd: z.number().nonnegative().nullable().default(null),
  idle_pause_minutes: z.number().int().positive().default(30),
  /** The window the audit log lists; no audit row is deleted when it passes. */
  audit_retention_days: auditRetentionDaysSchema.default(
    AUDIT_RETENTION_DEFAULT_DAYS,
  ),
  /**
   * Whether an audit read leaves out what people wrote in Slack. Off (the
   * default), it shows it.
   */
  audit_slack_text_hidden: z.boolean().default(false),
  /**
   * Whether a Slack guest may call an agent at all. Reads as off, whatever
   * is stored, while this version keeps guest use closed.
   */
  slack_guest_enabled: z.boolean().default(false),
  /**
   * Whether the engine asks Anthropic (api.anthropic.com) about a host
   * before WebFetch dials it. Off (the default), sessions skip that check;
   * the egress allowlist still decides what a session may reach.
   */
  web_fetch_preflight: z.boolean().default(false),
  /**
   * Whether sessions may use the engine's WebSearch tool. Off for a workspace
   * made from this release on; one made before was turned on when the
   * setting came. An agent can be turned off on its own.
   */
  web_search: z.boolean().default(false),
  web_search_domains: webSearchDomainsSchema.nullable().default(null),
  /**
   * Whether every agent's sessions may read a public address that no allowed
   * address lists: GET, HEAD and OPTIONS only, by name, never by IP address.
   * One agent can be turned on while this is off.
   */
  public_web_read: z.boolean().default(false),
  /**
   * Whether an agent made from now on starts with the public package
   * registries on (`packages_enabled`). Absent is off: only a workspace made
   * with its installation has it written on, so one made before this setting,
   * and one restored from a backup of that time, stays off until an owner
   * turns it on. No agent that exists already changes with it.
   */
  new_agent_packages: z.boolean().default(false),
  /**
   * How far back, and how many posts at a time, a conversation reads a
   * channel its agent is in. It may go on to earlier posts from there.
   */
  channel_history_days: channelHistoryDaysSchema.default(
    CHANNEL_HISTORY_DEFAULT_DAYS,
  ),
  channel_history_posts: channelHistoryPostsSchema.default(
    CHANNEL_HISTORY_DEFAULT_POSTS,
  ),
  /**
   * Whether an agent someone calls in Slack may search every public channel,
   * those it is not in too; one agent may be turned off on its own.
   */
  channel_search: z.boolean().default(true),
  /**
   * What agents may do in Slack channels shared with another organization.
   * `calls`: be called there and post there. `tools` and `files`: whether an
   * agent's managers may turn each on, channel by channel; neither holds while
   * `calls` is off.
   */
  shared_channel_calls: z.boolean().default(true),
  shared_channel_tools: z.boolean().default(false),
  shared_channel_files: z.boolean().default(false),
  /**
   * Whether an owner left the GitHub step out of the workspace's first steps,
   * for every owner. It connects and disconnects nothing.
   */
  github_setup_skipped: z.boolean().default(false),
  achievement_judge: judge.prefault({}),
});

/** What a write accepts: an unknown key is refused. */
export const workspaceSettingsSchema = z
  .object(workspaceSettingsFields(achievementJudgeSettingsSchema))
  .strict();

/**
 * What a read of `workspaces.settings` accepts. Every build adds keys to that
 * jsonb, and an older replica or a rolled-back install meets rows a newer
 * build wrote, so a key unknown here is left out of the result (the stored row
 * keeps it) instead of failing GET /v1/auth/me. Reading stays lenient first,
 * writing strict later, as for migrations.
 */
export const storedWorkspaceSettingsSchema = z.object(
  workspaceSettingsFields(storedAchievementJudgeSettingsSchema),
);

export const workspaceParamsSchema = z
  .object({ id: workspaceIdSchema })
  .strict();

export const auditRetentionRequestSchema = z
  .object({ audit_retention_days: auditRetentionDaysSchema })
  .strict();
export const auditRetentionResponseSchema = auditRetentionRequestSchema;

export const auditSlackTextRequestSchema = z
  .object({ audit_slack_text_hidden: z.boolean() })
  .strict();
export const auditSlackTextResponseSchema = z
  .object({
    audit_slack_text_hidden: z.boolean(),
    receipt_id: receiptIdSchema,
  })
  .strict();

/** The values sent change; the rest stay as they are. */
export const achievementJudgeRequestSchema = z
  .object(achievementJudgeValues)
  .strict()
  .partial()
  .refine(namesOne, NAMES_ONE);
export type AchievementJudgeRequest = z.infer<
  typeof achievementJudgeRequestSchema
>;
export const achievementJudgeResponseSchema = z
  .object({
    achievement_judge: achievementJudgeSettingsSchema,
    /** The enabled `openai_decisions` connections `connection_id` may name. */
    connections: z.array(z.string().min(1)),
  })
  .strict();
export const achievementJudgeChangeResponseSchema = z
  .object({
    achievement_judge: achievementJudgeSettingsSchema,
    receipt_id: receiptIdSchema,
  })
  .strict();

export const slackGuestRequestSchema = z
  .object({ slack_guest_enabled: z.boolean() })
  .strict();
export const slackGuestResponseSchema = slackGuestRequestSchema;

export const webFetchPreflightRequestSchema = z
  .object({ web_fetch_preflight: z.boolean() })
  .strict();
export const webFetchPreflightResponseSchema = z
  .object({ web_fetch_preflight: z.boolean(), receipt_id: receiptIdSchema })
  .strict();

const webSearchSettingSchema = z
  .object({
    web_search: z.boolean(),
    web_search_domains: webSearchDomainsSchema.nullable(),
  })
  .strict();
export type WebSearchSetting = z.infer<typeof webSearchSettingSchema>;
/** The values sent change; the rest stay as they are. */
export const webSearchRequestSchema = webSearchSettingSchema
  .partial()
  .extend({
    expected_web_search_domains: webSearchDomainsSchema
      .nullable()
      .optional()
      .meta({ description: `Sent with \`web_search_domains\`. ${EXPECTED}` }),
  })
  .refine(namesOne, NAMES_ONE);
export const webSearchResponseSchema = webSearchSettingSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();
export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>;

/**
 * Whether one agent's sessions may use WebSearch: only while its workspace
 * has it on, and the agent is not turned off on its own.
 */
export const agentWebSearchRequestSchema = z
  .object({ web_search_off: z.boolean() })
  .strict();
export const agentWebSearchSchema = z
  .object({ web_search_off: z.boolean(), workspace_web_search: z.boolean() })
  .strict();
export type AgentWebSearch = z.infer<typeof agentWebSearchSchema>;

export const publicWebReadRequestSchema = z
  .object({ public_web_read: z.boolean() })
  .strict();
export const publicWebReadResponseSchema = z
  .object({ public_web_read: z.boolean(), receipt_id: receiptIdSchema })
  .strict();

export const newAgentPackagesRequestSchema = z
  .object({ new_agent_packages: z.boolean() })
  .strict();
export const newAgentPackagesResponseSchema = newAgentPackagesRequestSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();

export const githubSetupSkipRequestSchema = z
  .object({ github_setup_skipped: z.boolean() })
  .strict();
export const githubSetupSkipResponseSchema = githubSetupSkipRequestSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();

const channelReadingSettingSchema = z
  .object({
    channel_history_days: channelHistoryDaysSchema,
    channel_history_posts: channelHistoryPostsSchema,
    channel_search: z.boolean(),
  })
  .strict();
export type ChannelReadingSetting = z.infer<typeof channelReadingSettingSchema>;
/** The values sent change; the rest stay as they are. */
export const channelReadingRequestSchema = channelReadingSettingSchema
  .partial()
  .refine(namesOne, NAMES_ONE);
export type ChannelReadingRequest = z.infer<typeof channelReadingRequestSchema>;
export const channelReadingResponseSchema = channelReadingSettingSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();

const sharedChannelsSettingSchema = z
  .object({
    shared_channel_calls: z.boolean(),
    shared_channel_tools: z.boolean(),
    shared_channel_files: z.boolean(),
  })
  .strict();
export type SharedChannelsSetting = z.infer<typeof sharedChannelsSettingSchema>;
/** The values sent change; the rest stay as they are. */
export const sharedChannelsRequestSchema = sharedChannelsSettingSchema
  .partial()
  .refine(namesOne, NAMES_ONE);
export type SharedChannelsRequest = z.infer<typeof sharedChannelsRequestSchema>;
export const sharedChannelsResponseSchema = sharedChannelsSettingSchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();

/**
 * Whether one agent may search the public channels it is not in: only while
 * its workspace has it on, and the agent is not turned off on its own.
 */
export const agentChannelSearchRequestSchema = z
  .object({ channel_search_off: z.boolean() })
  .strict();
export const agentChannelSearchSchema = z
  .object({
    channel_search_off: z.boolean(),
    workspace_channel_search: z.boolean(),
  })
  .strict();
export type AgentChannelSearch = z.infer<typeof agentChannelSearchSchema>;

/**
 * Whether one agent's sessions may read unlisted public addresses: they may
 * when the agent or its workspace has it on.
 */
export const agentPublicWebReadSchema = z
  .object({
    public_web_read: z.boolean(),
    workspace_public_web_read: z.boolean(),
  })
  .strict();
export type AgentPublicWebRead = z.infer<typeof agentPublicWebReadSchema>;

/**
 * `details.reason_code` of every refusal an emergency stop of the whole
 * workspace makes while it holds: a new session, a session's input, resume
 * or recovery decision, and the egress authorizer's answer to a call of that
 * workspace. An owner's stop, not a failure of the worker or the platform.
 */
export const WORKSPACE_STOPPED_REASON = "workspace_stopped";
/** What each of those refusals says. */
export const WORKSPACE_STOPPED_MESSAGE =
  "An owner emergency-stopped this workspace; it starts no session, takes no input and makes no call out until it is turned on again";

/** Why the workspace is stopped, or turned on again: required, kept in the receipt. */
export const workspaceEmergencyStopRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();

/** What the stop stopped, as counts only: nothing anyone wrote is returned. */
export const workspaceEmergencyStopResponseSchema = z
  .object({
    workspace_id: workspaceIdSchema,
    stopped: z
      .object({
        sessions: z.number().int().nonnegative(),
        turns: z.number().int().nonnegative(),
        posts: z.number().int().nonnegative(),
      })
      .strict(),
    receipt_id: receiptIdSchema,
  })
  .strict();

/**
 * The workspace is on again, or was not stopped: then `receipt_id` is null
 * and nothing was written.
 */
export const reenableWorkspaceResponseSchema = z
  .object({
    workspace_id: workspaceIdSchema,
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export const renameWorkspaceRequestSchema = z
  .object({
    name: workspaceNameInputSchema,
    expected_name: workspaceNameSchema.meta({
      description:
        "The name as last read. Nothing changes when it is another by now.",
    }),
  })
  .strict();
/** `receipt_id` is null when the workspace already had the name. */
export const renameWorkspaceResponseSchema = z
  .object({ name: workspaceNameSchema, receipt_id: receiptIdSchema.nullable() })
  .strict();

export const workspaceSchema = z
  .object({
    id: workspaceIdSchema,
    slug: workspaceSlugSchema,
    name: workspaceNameSchema,
    settings: workspaceSettingsSchema,
    created_at: timestampSchema,
  })
  .strict();

/**
 * What ended or blocked someone's access: a manager of the workspace, Slack
 * saying their account there is deactivated, or a sign-in provider saying the
 * same of the account it signs them in by.
 */
export const ACCESS_ENDED_BY_VALUES = [
  "manager",
  "slack",
  "login_provider",
] as const;
export type AccessEndedBy = (typeof ACCESS_ENDED_BY_VALUES)[number];

/**
 * `details.reason_code` where Werft does not let someone in: a sign-in provider
 * that is followed says their account with it is off.
 */
export const COMPANY_ACCOUNT_OFF = "company_account_off";

/**
 * `details.reason_code` where a member stays disabled: an invite took their
 * email to a new account, or a company account of theirs alone.
 */
export const MEMBER_REPLACED = "replaced";
export const MEMBER_SIGN_IN_REPLACED = "sign_in_replaced";
export type MemberReplaced =
  | typeof MEMBER_REPLACED
  | typeof MEMBER_SIGN_IN_REPLACED;

/**
 * What a member can do about a company account that is not known to be theirs,
 * once they are on: sign in some other way and `connect` it, sign in by what
 * they have at most and connect nothing (`earlier`), or `none`: nothing they
 * have lets them in.
 */
export const WAY_BACK_IN_VALUES = ["connect", "earlier", "none"] as const;
export type WayBackIn = (typeof WAY_BACK_IN_VALUES)[number];

export const memberViewSchema = z
  .object({
    user_id: userIdSchema,
    email: emailSchema,
    display_name: displayNameSchema,
    photo_url: photoUrlSchema,
    role: workspaceRoleSchema,
    disabled_at: timestampSchema.nullable(),
    created_at: timestampSchema,
  })
  .strict();

/**
 * Why the caller may not do something to a member: the lower-cased error code
 * the write answers with, `primary_owner`, `company_account_off`, `replaced`
 * or `sign_in_replaced` (reasons of the write's `REVISION_CONFLICT`), or
 * `unchanged` when it would answer 200 and
 * change nothing. A list never says `last_owner`: only two owners demoting or
 * disabling each other at once reach it, or a caller whose own sign-in is
 * blocked, and the write's row locks decide.
 */
export const MEMBER_REFUSAL_VALUES = [
  "self_protected",
  "primary_owner",
  "last_owner",
  "member_disabled",
  "account_disabled",
  COMPANY_ACCOUNT_OFF,
  MEMBER_REPLACED,
  MEMBER_SIGN_IN_REPLACED,
  "unchanged",
] as const;
export const memberRefusalSchema = z.enum(MEMBER_REFUSAL_VALUES);

export const memberVerdictSchema = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true) }).strict(),
  z.object({ allowed: z.literal(false), reason: memberRefusalSchema }).strict(),
]);

/** What the caller may do to one member, worked out when the list was read. */
export const memberActionsSchema = z
  .object({
    change_role: z
      .object({
        owner: memberVerdictSchema,
        member: memberVerdictSchema,
      })
      .strict(),
    disable: memberVerdictSchema,
    enable: memberVerdictSchema,
    /** Absent from a server that blocks no sign-in. */
    unblock: memberVerdictSchema.exactOptional(),
  })
  .strict();

export const MEMBER_TOKEN_REVOCATION_STATE_VALUES = [
  "revoking",
  "unconfirmed",
] as const;

/** A token of a disabled member's own connection that is not known revoked. */
export const memberTokenRevocationSchema = z
  .object({
    id: z.uuid(),
    state: z.enum(MEMBER_TOKEN_REVOCATION_STATE_VALUES).meta({
      description:
        "`revoking` while Werft still asks the service to revoke it, for up to a day. `unconfirmed` when the service has no way to be asked, or never did it: Werft deleted its copy, and somebody has to cut it off at the service.",
    }),
    server_name: z.string(),
    server_origin: z.string().meta({
      description: "Where the service is, such as `https://mcp.example.com`.",
    }),
  })
  .strict();

export const ADMINISTERED_VIA_VALUES = ["user", "team"] as const;

export const administeredAgentSchema = z
  .object({
    id: agentIdSchema,
    name: z.string(),
    via: z.enum(ADMINISTERED_VIA_VALUES).meta({
      description:
        "`user` when the member is the agent's manager themselves, `team` when only a team they belong to is. A member who is both is listed once, as `user`.",
    }),
  })
  .strict();

/** A row of the member list: the member and what the caller may do to them. */
export const memberRowSchema = memberViewSchema
  .extend({
    primary_owner: z.boolean().exactOptional().meta({
      description:
        "Whether the member is the workspace's primary owner: an owner, and the only one who may audit read others' sessions and conversations. Absent from a server that has no such role.",
    }),
    actions: memberActionsSchema,
    blocked_at: timestampSchema.nullable().exactOptional().meta({
      description:
        "Since when the member cannot sign in or make a personal API key, though they keep their role: their Slack account or their account with a sign-in provider was deactivated and the workspace cannot do without them. Null when they can. Absent from a server older than the field.",
    }),
    departure: z
      .object({
        ended_by: z.enum(ACCESS_ENDED_BY_VALUES).nullable().meta({
          description:
            "`manager` when an owner disabled them, `slack` when Slack said their account was deactivated, `login_provider` when a sign-in provider said so of their account with it (`company_account.ended_by` names it). Null for one disabled before Werft kept it.",
        }),
        by_name: z.string().nullable().meta({
          description:
            "The owner who disabled them, by name. Null where nobody pressed it or Werft did not keep it.",
        }),
        slack_deactivated: z.boolean().meta({
          description:
            "Whether Slack says the Slack account they had linked is deactivated now: once enabled, they can use the console but not Slack.",
        }),
      })
      .strict()
      .nullable()
      .exactOptional()
      .meta({
        description:
          "What disabled the member; `disabled_at` says when. Null while they are not disabled. Absent from a server older than the field.",
      }),
    company_account: z
      .object({
        ended_by: z.string().nullable().meta({
          description:
            "The sign-in provider, by name, whose word disabled or blocked the member. Null when something else did.",
        }),
        off_at: z.string().nullable().meta({
          description:
            "The sign-in provider, by name, that says their account with it is off now: until it turns them on, they cannot be enabled here. Null when none does.",
        }),
        new_account: z.boolean().meta({
          description:
            "Whether a sign-in provider's list has an account with the disabled member's address that is not known to be theirs. Enabling them does not link it: they sign in as before and connect it themselves.",
        }),
        unlinked_from: z.string().nullable().meta({
          description:
            "The sign-in provider, by name, whose list has no account that is known to be theirs, though it had one or has one with their address that was not linked as they were enabled: turning their account off there does not disable them here until they connect it themselves. Null when none, also for a member who never had one.",
        }),
        to_connect: z.boolean().meta({
          description:
            "Whether the member is enabled and no sign-in provider that is on lets them in until they connect an account themselves: none is taken for theirs by its email, whichever provider it is at.",
        }),
        way_in: z.enum(WAY_BACK_IN_VALUES).nullable().meta({
          description:
            "What the member can do about an account that is not taken for theirs by its email, once they are enabled: `connect` it after signing in another way, sign in at most by what they have and connect nothing (`earlier`), or `none`: they have no way to sign in. Null when they have none to connect, unless they are disabled and have no way to sign in.",
        }),
        has_password: z.boolean().nullable().exactOptional().meta({
          description:
            "Where `way_in` is `none`, whether the member has a password, which would let them in to connect an account while password sign-in is open. Null otherwise. Absent from a server older than the field.",
        }),
      })
      .strict()
      .exactOptional()
      .meta({
        description:
          "What the sign-in providers the workspace follows have to do with the member's access. Absent from a server older than the field.",
      }),
    token_revocations: z
      .array(memberTokenRevocationSchema)
      .exactOptional()
      .meta({
        description:
          "Of a disabled member: the tokens of their own connections that are not known to be revoked at the service. Absent from a server older than the field.",
      }),
    assigned_agents: z.array(administeredAgentSchema).meta({
      description:
        "The agents the member administers, archived agents left out, by name. A team counts while it is not archived and the member has not left it. A disabled member keeps the grants listed here; they act again once the member is enabled.",
    }),
    /**
     * The teams the member is in, by name, archived ones left out. Absent from
     * a server older than the field.
     */
    teams: z
      .array(z.object({ id: z.uuid(), name: z.string() }).strict())
      .exactOptional(),
    last_active_at: timestampSchema.nullable().meta({
      description:
        "When the member last used the web console: a web sign-in, or a web request, recorded at most once an hour. API key calls, Slack and session activity do not count. It stays after the web session expires, is signed out or revoked: only the member's next sign-in removes old sessions, and that sign-in is newer. Null when the member has never signed in to the web console.",
    }),
  })
  .strict();

export const INVITE_STATUS_VALUES = [
  "pending",
  "accepted",
  "revoked",
  "expired",
] as const;
export const inviteStatusSchema = z.enum(INVITE_STATUS_VALUES);

/**
 * The stored invite. It deliberately has no token field: only the hash is
 * persisted, so a leaked row cannot be redeemed.
 */
export const inviteSchema = z
  .object({
    id: inviteIdSchema,
    workspace_id: workspaceIdSchema,
    email: emailSchema,
    role: workspaceRoleSchema,
    invited_by: userIdSchema,
    status: inviteStatusSchema,
    expires_at: timestampSchema,
    accepted_at: timestampSchema.nullable(),
    revoked_at: timestampSchema.nullable(),
    created_at: timestampSchema,
  })
  .strict()
  .superRefine((invite, ctx) => {
    // The status and the audit timestamps answer the same question — is this
    // still redeemable — so they cannot give different answers. `expired` is
    // the one status with no timestamp of its own: `expires_at` already
    // carries it, and a row is expired by the clock rather than by a write.
    const stamped = {
      accepted: invite.accepted_at,
      revoked: invite.revoked_at,
    } as const;
    for (const [status, at] of Object.entries(stamped)) {
      const field = `${status}_at` as const;
      if (invite.status === status && at === null) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `a ${status} invite carries its ${field}`,
        });
      }
      if (invite.status !== status && at !== null) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `only a ${status} invite carries ${field}`,
        });
      }
    }
  });

export const createInviteRequestSchema = z
  .object({ email: newEmailSchema, role: workspaceRoleSchema })
  .strict();

/**
 * `details.reason_code` of the 409 ALREADY_EXISTS that POST /v1/invites
 * answers when the address belongs to a member whose membership is on.
 */
export const INVITE_ALREADY_MEMBER = "already_member";

/**
 * The only place an invite token ever appears. It is returned once, to the
 * inviter, and never read back from storage.
 */
export const createInviteResponseSchema = z
  .object({
    invite_id: inviteIdSchema,
    invite_token: z.string().min(32).max(256),
    /** The console path that accepts the invite; its fragment is the token. */
    accept_path: z.string().startsWith("/invite#token=").max(512),
    /** `accept_path` on CONSOLE_ORIGIN; null when that is unset. */
    accept_url: z.string().url().max(2048).nullable(),
    expires_at: timestampSchema,
  })
  .strict();

export const INVITE_TTL_DAYS = 7;
export const INVITE_LIST_LIMIT = 200;
export const inviteTokenSchema = createInviteResponseSchema.shape.invite_token;

export const inviteIdParamsSchema = z.object({ id: inviteIdSchema }).strict();
export const memberUserParamsSchema = z
  .object({ user_id: userIdSchema })
  .strict();

// Deactivation is its own route; this patch changes the role only.
export const updateMemberRequestSchema = z
  .object({ role: workspaceRoleSchema })
  .strict();
export const updateMemberResponseSchema = memberViewSchema;

export const ACCESS_REASON_MAX_BYTES = 1024;
const utf8 = new TextEncoder();

/** Disabling or enabling a membership or an account. */
export const setAccessRequestSchema = z
  .object({
    /** Kept on the receipt, for whoever reads the audit later. */
    reason: z
      .string()
      .min(1)
      .refine((text) => utf8.encode(text).length <= ACCESS_REASON_MAX_BYTES, {
        message: `Reason exceeds ${ACCESS_REASON_MAX_BYTES} UTF-8 bytes`,
        params: { code: PAYLOAD_TOO_LARGE_ISSUE },
      })
      .meta({
        description: `At most ${ACCESS_REASON_MAX_BYTES} bytes of UTF-8`,
      })
      .optional(),
  })
  .strict();

export const setAccessResponseSchema = z
  .object({
    member: memberViewSchema,
    /** Null when the state already was what was asked: nothing was written. */
    receipt_id: receiptIdSchema.nullable(),
    agents_left_without_manager: z
      .array(z.object({ id: agentIdSchema, name: z.string() }).strict())
      .meta({
        description:
          "Agents of this workspace whose managing team this disable left with no active member, so with no manager through it; empty otherwise. A disable is never refused for this: add someone active to each team.",
      }),
  })
  .strict();

export const unblockMemberResponseSchema = z
  .object({
    member: memberViewSchema,
    /** Null when they were not blocked: nothing was written. */
    receipt_id: receiptIdSchema.nullable(),
  })
  .strict();

export const memberDepartureSchema = z
  .object({
    agents_without_manager: z
      .array(z.object({ id: agentIdSchema, name: z.string() }).strict())
      .meta({
        description:
          "Agents of this workspace whose managing team would have no active manager without the member.",
      }),
    pending_invites: z.int().nonnegative().meta({
      description:
        "How many invites they sent can still be accepted, and could not be once they are disabled or no owner any more.",
    }),
  })
  .strict();

export const memberTokenRevocationParamsSchema = z
  .object({ user_id: userIdSchema, revocation_id: z.uuid() })
  .strict();
export const confirmMemberTokenRevokedResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();

export const MEMBER_SEARCH_MAX_CHARS = 200;
export const MEMBER_USER_IDS_MAX = PAGE_LIMIT_MAX;
export const listMembersQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().min(1).max(MEMBER_SEARCH_MAX_CHARS).optional().meta({
    description:
      "Matches a member whose display name or email contains it, ignoring case. `%` and `_` match themselves.",
  }),
  user_ids: z
    .string()
    .min(1)
    .max(MEMBER_USER_IDS_MAX * 37)
    .transform((value) => value.split(","))
    .pipe(z.array(userIdSchema).min(1).max(MEMBER_USER_IDS_MAX))
    .optional()
    .meta({
      description: `Comma-separated user ids, at most ${MEMBER_USER_IDS_MAX}: keeps the members among them, in the list's order. An id of no member is left out.`,
    }),
});
/** Oldest membership first, user id breaking ties. */
export const listMembersResponseSchema = pageSchema(memberRowSchema)
  .extend({
    assignable_roles: z.array(workspaceRoleSchema).meta({
      description:
        "The roles the caller may invite someone as now. The same on every page and search.",
    }),
    total: z.int().nonnegative().optional().meta({
      description:
        "How many people match, over every page. Absent from a server older than the field.",
    }),
  })
  .strict();
/** Newest first; at most INVITE_LIST_LIMIT. */
export const listInvitesResponseSchema = z
  .object({ items: z.array(inviteSchema).max(INVITE_LIST_LIMIT) })
  .strict();

export type AuditRetentionRequest = z.infer<typeof auditRetentionRequestSchema>;
export type SlackGuestRequest = z.infer<typeof slackGuestRequestSchema>;
export type WebFetchPreflightRequest = z.infer<
  typeof webFetchPreflightRequestSchema
>;
export type WebFetchPreflightResponse = z.infer<
  typeof webFetchPreflightResponseSchema
>;
export type RenameWorkspaceResponse = z.infer<
  typeof renameWorkspaceResponseSchema
>;
export type AchievementJudgeSettings = z.infer<
  typeof achievementJudgeSettingsSchema
>;
export type AchievementJudgeResponse = z.infer<
  typeof achievementJudgeResponseSchema
>;
export type AchievementJudgeChangeResponse = z.infer<
  typeof achievementJudgeChangeResponseSchema
>;
export type WorkspaceEmergencyStopRequest = z.infer<
  typeof workspaceEmergencyStopRequestSchema
>;
export type WorkspaceEmergencyStopResponse = z.infer<
  typeof workspaceEmergencyStopResponseSchema
>;
export type ReenableWorkspaceResponse = z.infer<
  typeof reenableWorkspaceResponseSchema
>;
export type Workspace = z.infer<typeof workspaceSchema>;
export type MemberView = z.infer<typeof memberViewSchema>;
export type MemberRefusal = z.infer<typeof memberRefusalSchema>;
export type MemberVerdict = z.infer<typeof memberVerdictSchema>;
export type MemberActions = z.infer<typeof memberActionsSchema>;
export type MemberTokenRevocation = z.infer<typeof memberTokenRevocationSchema>;
export type MemberDeparture = z.infer<typeof memberDepartureSchema>;
export type MemberRow = z.infer<typeof memberRowSchema>;
export type Invite = z.infer<typeof inviteSchema>;
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>;
export type ListMembersResponse = z.infer<typeof listMembersResponseSchema>;
export type ListInvitesResponse = z.infer<typeof listInvitesResponseSchema>;
