import { z } from "zod";

import { slackIdSchema } from "../../access-control/agent-identities.ts";
import {
  type SECRET_PURPOSE_VALUES,
  slackSecretSummarySchema,
} from "../../access-control/slack-secrets.ts";
import { workspaceParamsSchema } from "../../access-control/workspaces.ts";
import { agentIdSchema, timestampSchema } from "../../shared/index.ts";
import { LIST_OR_CHANGE, listOrChange } from "../../shared/setting-change.ts";

/**
 * `agent`: one app per agent, created by the platform. `link`: the
 * workspace's account-linking app, also platform-made.
 */
export const SLACK_APP_KIND_VALUES = ["agent", "link"] as const;

/**
 * `creating` is written before Slack is asked, so a lost answer leaves a
 * trace instead of a second app. `failed`: Slack refused, no app exists.
 * `abandoned`: a `creating` row a person chose to give up on; Slack may
 * still hold that app.
 */
export const SLACK_APP_STATE_VALUES = [
  "creating",
  "created",
  "failed",
  "abandoned",
  "deleting",
  "deleted",
] as const;

/** Every purpose but the workspace's config token. */
export const SLACK_APP_SECRET_PURPOSE_VALUES = [
  "slack_signing_secret",
  "slack_client_secret",
  "slack_bot_token",
] as const satisfies readonly (typeof SECRET_PURPOSE_VALUES)[number][];

export const slackAppKindSchema = z.enum(SLACK_APP_KIND_VALUES);
export const slackAppStateSchema = z.enum(SLACK_APP_STATE_VALUES);
export const slackAppIdSchema = z.uuid();

export const slackAppSchema = z
  .object({
    id: slackAppIdSchema,
    kind: slackAppKindSchema,
    agent_id: agentIdSchema.nullable(),
    state: slackAppStateSchema,
    /**
     * True on a read of a `creating` app whose creation was cut short: Slack
     * may or may not hold it, and a workspace owner makes it again. Left out
     * of every other app.
     */
    uncertain: z.boolean().optional(),
    /** Slack's app id; null until Slack has answered the create call. */
    app_id: slackIdSchema.nullable(),
    client_id: z.string().min(1).max(64).nullable(),
    redirect_url: z.url(),
    /** The Slack user whose config token created the app (its collaborator). */
    created_by_token_user: slackIdSchema.nullable(),
    /**
     * On a read of a `created` app whose Slack workspace is not the one the
     * workspace's config token is of now: that token can neither manage nor
     * install it. An installed app goes on working. Left out otherwise, and
     * where the app's Slack workspace is not known.
     */
    token_team_changed: z
      .object({
        made_in_team_id: slackIdSchema,
        token_team_id: slackIdSchema,
      })
      .strict()
      .optional(),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    /** Whether each secret is stored; never the values. */
    secrets: z
      .object({
        slack_signing_secret: slackSecretSummarySchema,
        slack_client_secret: slackSecretSummarySchema,
        slack_bot_token: slackSecretSummarySchema,
      })
      .strict(),
  })
  .strict();

/**
 * Something the caller should know that did not stop the request: the
 * config token now belongs to another Slack user, who becomes each new
 * app's collaborator. On a create, `previous_user_id` made the workspace's
 * previous app; on a read, it made this app, which the new user may not be
 * able to manage or install.
 */
export const slackWarningSchema = z
  .object({
    code: z.literal("config_token_issuer_changed"),
    previous_user_id: slackIdSchema,
    user_id: slackIdSchema,
  })
  .strict();

/**
 * Why the agent's Slack mentions and DMs are refused with a notice while
 * connecting still goes ahead. `repository_required`: the active settings
 * need a repository and name none, or their GitHub settings cannot be read.
 * `settings_unavailable`: the active settings' connection is disabled or
 * gone, or its model left the connection's list. `no_active_settings`:
 * nothing is activated yet.
 */
export const slackAgentWarningSchema = z.discriminatedUnion("code", [
  z
    .object({
      code: z.literal("repository_required"),
      settings_id: z.string(),
    })
    .strict(),
  z
    .object({
      code: z.literal("settings_unavailable"),
      settings_id: z.string(),
    })
    .strict(),
  z.object({ code: z.literal("no_active_settings") }).strict(),
]);

export const createSlackAppRequestSchema = z
  .object({
    /**
     * Give up on an earlier creation whose answer was lost (409
     * SLACK_APP_CREATING with `uncertain: true`) after checking Slack holds
     * no such app, and create a new one.
     */
    replace_uncertain: z.boolean().default(false),
  })
  .strict();

export const createSlackAppResponseSchema = z
  .object({
    slack_app: slackAppSchema,
    /** False when the agent already had this app. */
    created: z.boolean(),
    warnings: z.array(
      z.discriminatedUnion("code", [
        slackWarningSchema,
        ...slackAgentWarningSchema.options,
      ]),
    ),
  })
  .strict();

export const CONFIG_TOKEN_STATE_VALUES = [
  "unset",
  "active",
  "needs_reentry",
] as const;

/**
 * Why an agent app's manifest is behind what this build sends; the console
 * shows it as needing an update. `config_token_inactive`: no active App
 * Configuration Token, so nothing was read or sent. `events_url_unset`: no
 * events address is known. `slack_refused`: Slack answered with an error.
 * `no_answer`: Slack's answer was lost.
 */
export const SLACK_MANIFEST_SYNC_ERROR_VALUES = [
  "config_token_inactive",
  "events_url_unset",
  "slack_refused",
  "no_answer",
] as const;

export const slackManifestSyncErrorSchema = z.enum(
  SLACK_MANIFEST_SYNC_ERROR_VALUES,
);

/**
 * The last check of the app's manifest against this build: at each start
 * of the API (an app whose manifest lacks only events is sent it), on a
 * recheck and on Finalize. `error` is null when nothing is left for Werft
 * to send on its own: the manifest was current or was sent, or it waits for
 * an install (no event subscription yet, or bot scopes that changed). Null
 * before the first check.
 */
export const slackManifestSyncSchema = z
  .object({
    error: slackManifestSyncErrorSchema.nullable(),
    checked_at: timestampSchema,
  })
  .strict();

/**
 * The features of `SLACK_FEATURES`, in its order. Named apart from it, so a
 * browser that checks answers does not load every feature's scopes and events.
 */
export const SLACK_FEATURE_ID_VALUES = [
  "base",
  "reactions",
  "direct_messages",
  "files",
  "send_files",
  "quick_asks",
  "code_channels",
  "channel_search",
] as const;
export const slackFeatureIdSchema = z.enum(SLACK_FEATURE_ID_VALUES);
export type SlackFeatureId = z.infer<typeof slackFeatureIdSchema>;

/** A feature that is off until the app is approved again, and the scopes it lacks. */
export const slackMissingFeatureSchema = z
  .object({
    feature: slackFeatureIdSchema,
    scopes: z.array(z.string().min(1)).min(1),
  })
  .strict();
export type SlackMissingFeature = z.infer<typeof slackMissingFeatureSchema>;

/**
 * The bot scopes this build asks for that the app's install does not hold:
 * the manifest's scopes grew after the install, so an owner must send the
 * manifest and approve the install again (OAuth). Until then only what
 * needs a missing scope is off.
 */
export const slackReauthorizationSchema = z
  .object({ missing_scopes: z.array(z.string()).min(1) })
  .strict();
export type SlackReauthorization = z.infer<typeof slackReauthorizationSchema>;

export const getSlackAppResponseSchema = z
  .object({
    slack_app: slackAppSchema.nullable(),
    event_url: z.url().nullable(),
    events: z
      .object({
        state: z.enum(["verified", "pending", "failed"]),
        checked_at: timestampSchema.nullable(),
        /** The Request URL last sent to Slack; null while none has been. */
        url: z.url().nullable(),
        error: z.string().max(128).optional(),
        /**
         * When a request signed by the app last arrived, kept to within a
         * minute; absent before any. `state` stays `verified` when Slack stops sending.
         */
        last_received_at: timestampSchema.optional(),
      })
      .strict(),
    manifest_sync: slackManifestSyncSchema.nullable(),
    /** The same as `missing_features`, as scopes alone. */
    reauthorization: slackReauthorizationSchema.nullable(),
    /** What is off until the app is approved again in Slack. */
    missing_features: z.array(slackMissingFeatureSchema),
    warnings: z.array(
      z.discriminatedUnion("code", [
        slackWarningSchema,
        ...slackAgentWarningSchema.options,
      ]),
    ),
    /**
     * The workspace's App Configuration Token, so a console can say why an
     * app cannot be made before asking; only `active` can make one.
     */
    config_token: z.enum(CONFIG_TOKEN_STATE_VALUES),
  })
  .strict();

/**
 * `reinstall_required`: Slack answered the manifest update with
 * `permissions_updated` (the manifest asks for a scope the install lacks),
 * so the app must be installed again before the new scopes apply.
 */
export const recheckSlackAppEventsResponseSchema = getSlackAppResponseSchema
  .extend({ reinstall_required: z.boolean() })
  .strict();

export const slackAppSettingsSchema = z
  .object({
    // Every channel in use, connected before or after, follows it; DMs do not.
    mention_only: z.boolean(),
  })
  .strict();

/**
 * `gone`: Slack deleted or deactivated the bot, or no longer lists it.
 * `unverified`: allowed and still answered, but outside the part of a large
 * workspace's list that was read, so not checked now.
 */
export const SLACK_BOT_STATE_VALUES = ["active", "gone", "unverified"] as const;

/** A bot of the agent's Slack workspace, and whether the agent answers it. */
export const slackBotSchema = z
  .object({
    user_id: slackIdSchema,
    /** Null when Slack lists it no longer, or it is unverified. */
    name: z.string().min(1).max(255).nullable(),
    state: z.enum(SLACK_BOT_STATE_VALUES),
    allowed: z.boolean(),
  })
  .strict();

export const getSlackAppBotsResponseSchema = z
  .object({
    /** The workspace's live bots, then the allowed ones that are gone. */
    items: z.array(slackBotSchema),
    /**
     * Slack's list was longer than what was read: a bot missing from
     * `items` can still be added by its user id.
     */
    truncated: z.boolean(),
  })
  .strict();

/**
 * Why a bot id was refused: the agent's own, another agent's of this Werft
 * install, another team's, no bot.
 */
export const SLACK_BOT_REFUSAL_VALUES = [
  "slack_bot_own",
  "slack_bot_werft_agent",
  "slack_bot_other_team",
  "slack_bot_unknown",
] as const;

const botIdsSchema = z
  .array(slackIdSchema)
  .refine((ids) => new Set(ids).size === ids.length, {
    message: "must not repeat a bot",
  });

export const putSlackAppBotsRequestSchema = z
  .object({
    add_user_ids: botIdsSchema.optional(),
    remove_user_ids: botIdsSchema.optional(),
    allowed_user_ids: botIdsSchema.optional().meta({
      deprecated: true,
      description:
        "The whole list. Answers 409 when it is not the saved list: send what to add and what to remove instead.",
    }),
  })
  .strict()
  .refine(
    listOrChange("allowed_user_ids", "add_user_ids", "remove_user_ids"),
    LIST_OR_CHANGE,
  );

export type SlackBot = z.infer<typeof slackBotSchema>;
export type SlackBotRefusal = (typeof SLACK_BOT_REFUSAL_VALUES)[number];
export type GetSlackAppBotsResponse = z.infer<
  typeof getSlackAppBotsResponseSchema
>;
export type PutSlackAppBotsRequest = z.infer<
  typeof putSlackAppBotsRequestSchema
>;

export const getSlackAppManifestResponseSchema = z
  .object({
    manifest_yaml: z.string(),
  })
  .strict();

export type SlackAppSettings = z.infer<typeof slackAppSettingsSchema>;

export const slackAppParamsSchema = workspaceParamsSchema
  .extend({ app_id: slackAppIdSchema })
  .strict();

/** The Slack calls a delete makes once Werft's side is closed. */
export const SLACK_APP_CLEANUP_STEP_VALUES = [
  "auth.revoke",
  "apps.manifest.delete",
] as const;

/**
 * What the Slack side of a delete came to. `failed`: the steps named did
 * not go through, so the app may still be in Slack; the delete stands.
 * `retrying`: Werft tries them again on its own; false when it is done or
 * waits for an owner, and absent in what an earlier release wrote.
 * `bot_token_unreadable`: the stored bot token did not open under this
 * server's master key, so `auth.revoke` was never sent and the token may
 * still work until it is revoked in Slack's app settings.
 */
export const slackAppCleanupSchema = z
  .object({
    outcome: z.enum(["done", "failed"]),
    failed_steps: z.array(z.enum(SLACK_APP_CLEANUP_STEP_VALUES)),
    message: z.string().nullable(),
    bot_token_unreadable: z.boolean(),
    retrying: z.boolean().optional(),
  })
  .strict();

export const deleteSlackAppResponseSchema = z
  .object({
    slack_app: slackAppSchema,
    /** Null when nothing was tried: it is done, or another try is due. */
    slack_cleanup: slackAppCleanupSchema.nullable(),
  })
  .strict();

const madeSlackAppSchema = z
  .object({
    slack_app: slackAppSchema,
    /** Null for the account-link app. */
    agent: z
      .object({
        id: agentIdSchema,
        name: z.string(),
        slug: z.string(),
        /** Whether the agent's bot is installed in Slack now. */
        installed: z.boolean(),
        /** True when the agent was deleted and its app was not. */
        deleted: z.boolean().optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export const listWorkspaceSlackAppsResponseSchema = z
  .object({
    /**
     * The apps this console made in the workspace and still keeps: agent apps
     * and the account-link app, not ones failed, abandoned or deleted.
     */
    items: z.array(madeSlackAppSchema),
    /**
     * Apps closed here that Werft could not take out of Slack: an owner
     * deletes each there, then has it checked again. One Werft still tries on
     * its own is not listed. One still `deleting` since an earlier release is.
     */
    left_in_slack: z.array(madeSlackAppSchema).optional(),
  })
  .strict();

/**
 * The addresses Slack is sent to, computed from the console's public origin
 * (CONSOLE_ORIGIN) and fixed paths. An operator copies them into a Slack app
 * made by hand. Null when the origin is unset, or (events) when Slack could
 * not reach it.
 */
export const slackPublicUrlsSchema = z
  .object({
    /** Where Sign in with Slack sends the browser back. */
    redirect_url: z.string().nullable(),
    /** `{agent_id}` stands for the agent's id: one events URL per agent. */
    events_url_template: z.string().nullable(),
  })
  .strict();

/**
 * The config token as the console shows it. `needs_reentry`: Slack no
 * longer takes the stored pair, or a rotation's result was lost; an owner
 * or owner pastes a new token.
 */
export const slackConfigTokenSummarySchema = slackSecretSummarySchema
  .extend({
    urls: slackPublicUrlsSchema,
    state: z.enum(CONFIG_TOKEN_STATE_VALUES),
    /** When the current access token expires; it is rotated before then. */
    expires_at: timestampSchema.nullable(),
    issuer: z
      .object({ user_id: slackIdSchema, team_id: slackIdSchema })
      .strict()
      .nullable(),
  })
  .strict();

export const putSlackConfigTokenResponseSchema = slackConfigTokenSummarySchema
  .extend({
    receipt_id: z.uuid(),
    warnings: z.array(slackWarningSchema),
  })
  .strict();

/**
 * Where Slack's event and interaction requests enter, for the whole
 * installation. `events_public_url` is what an owner saved: set only when
 * they enter apart from the console; null means the base computed from
 * CONSOLE_ORIGIN (`computed_events_base`, null when Slack could not reach
 * it). `events_url_template` is what Slack is sent, from whichever applies.
 */
export const slackSettingsSchema = z
  .object({
    events_public_url: z.string().nullable(),
    computed_events_base: z.string().nullable(),
    events_url_template: z.string().nullable(),
  })
  .strict();

/**
 * Removed Slack installs whose delete is past its deadline and not finished:
 * where and since when, never what was in them.
 */
export const slackOverduePurgesSchema = z
  .object({
    items: z.array(
      z
        .object({
          installation_id: z.uuid(),
          team_id: z.string(),
          /** Null for an install no agent of the workspace can be named for. */
          agent_name: z.string().nullable(),
          due_at: z.iso.datetime(),
        })
        .strict(),
    ),
  })
  .strict();
export type SlackOverduePurges = z.infer<typeof slackOverduePurgesSchema>;

/** The longest events address kept. */
export const SLACK_EVENTS_PUBLIC_URL_MAX = 2048;

/**
 * An absolute https URL without a query, fragment or credentials; a path
 * prefix is kept. Null clears it.
 */
export const updateSlackSettingsRequestSchema = z
  .object({
    events_public_url: z.string().max(SLACK_EVENTS_PUBLIC_URL_MAX).nullable(),
  })
  .strict();

/** How many apps one retry names at most. */
export const SLACK_EVENTS_RETRY_MAX = 100;

/**
 * Why an app was not sent the new events address: a manifest check's
 * reason, recorded on the app as its `manifest_sync`, or `not_found` (retry
 * only) when it is no longer a created agent app.
 */
export const SLACK_EVENTS_UPDATE_FAILURE_VALUES = [
  ...SLACK_MANIFEST_SYNC_ERROR_VALUES,
  "not_found",
] as const;

/** What one agent app was sent after the events address changed. */
export const slackEventsUpdateSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      slack_app_id: slackAppIdSchema,
      agent_id: agentIdSchema,
      name: z.string(),
      outcome: z.literal("updated"),
      /** Slack took new permissions with the manifest: install the app again. */
      reinstall_required: z.boolean(),
    })
    .strict(),
  z
    .object({
      slack_app_id: slackAppIdSchema,
      /** Null with `not_found`. */
      agent_id: agentIdSchema.nullable(),
      name: z.string().nullable(),
      outcome: z.literal("failed"),
      reason_code: z.enum(SLACK_EVENTS_UPDATE_FAILURE_VALUES),
    })
    .strict(),
  /**
   * Slack had not answered when the save stopped waiting; the outcome lands
   * on the app's `manifest_sync` once it does.
   */
  z
    .object({
      slack_app_id: slackAppIdSchema,
      agent_id: agentIdSchema,
      /** Null while the app's agent was still being read. */
      name: z.string().nullable(),
      outcome: z.literal("sending"),
    })
    .strict(),
]);

export const updateSlackSettingsResponseSchema = slackSettingsSchema
  .extend({
    /** Only when the saved address changed. */
    receipt_id: z.uuid().optional(),
    /**
     * One per created agent app of every workspace, after the address
     * committed; empty when nothing was sent.
     */
    updates: z.array(slackEventsUpdateSchema),
  })
  .strict();

/** The apps to send the events address in effect again. */
export const retrySlackEventsUpdatesRequestSchema = z
  .object({
    slack_app_ids: z.array(slackAppIdSchema).min(1).max(SLACK_EVENTS_RETRY_MAX),
  })
  .strict();

export const retrySlackEventsUpdatesResponseSchema = z
  .object({ updates: z.array(slackEventsUpdateSchema) })
  .strict();

export type SlackSettings = z.infer<typeof slackSettingsSchema>;
export type UpdateSlackSettingsRequest = z.infer<
  typeof updateSlackSettingsRequestSchema
>;
export type UpdateSlackSettingsResponse = z.infer<
  typeof updateSlackSettingsResponseSchema
>;
export type SlackEventsUpdateFailure =
  (typeof SLACK_EVENTS_UPDATE_FAILURE_VALUES)[number];
export type SlackEventsUpdate = z.infer<typeof slackEventsUpdateSchema>;
export type RetrySlackEventsUpdatesRequest = z.infer<
  typeof retrySlackEventsUpdatesRequestSchema
>;
export type RetrySlackEventsUpdatesResponse = z.infer<
  typeof retrySlackEventsUpdatesResponseSchema
>;
export type SlackAppKind = z.infer<typeof slackAppKindSchema>;
export type SlackAppState = z.infer<typeof slackAppStateSchema>;
export type SlackManifestSyncError = z.infer<
  typeof slackManifestSyncErrorSchema
>;
export type SlackManifestSync = z.infer<typeof slackManifestSyncSchema>;
export type SlackAppSecretPurpose =
  (typeof SLACK_APP_SECRET_PURPOSE_VALUES)[number];
export type SlackApp = z.infer<typeof slackAppSchema>;
export type SlackWarning = z.infer<typeof slackWarningSchema>;
export type SlackAgentWarning = z.infer<typeof slackAgentWarningSchema>;
export type CreateSlackAppRequest = z.infer<typeof createSlackAppRequestSchema>;
export type CreateSlackAppResponse = z.infer<
  typeof createSlackAppResponseSchema
>;
export type GetSlackAppResponse = z.infer<typeof getSlackAppResponseSchema>;
export type RecheckSlackAppEventsResponse = z.infer<
  typeof recheckSlackAppEventsResponseSchema
>;
export type DeleteSlackAppResponse = z.infer<
  typeof deleteSlackAppResponseSchema
>;
export type SlackAppCleanup = z.infer<typeof slackAppCleanupSchema>;
export type SlackAppCleanupStep =
  (typeof SLACK_APP_CLEANUP_STEP_VALUES)[number];
export type ListWorkspaceSlackAppsResponse = z.infer<
  typeof listWorkspaceSlackAppsResponseSchema
>;
export type SlackPublicUrls = z.infer<typeof slackPublicUrlsSchema>;
export type SlackConfigTokenSummary = z.infer<
  typeof slackConfigTokenSummarySchema
>;
export type PutSlackConfigTokenResponse = z.infer<
  typeof putSlackConfigTokenResponseSchema
>;
