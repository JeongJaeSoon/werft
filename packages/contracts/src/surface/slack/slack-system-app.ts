import { z } from "zod";

import { slackIdSchema } from "../../access-control/agent-identities.ts";
import { displayNameSchema } from "../../access-control/workspaces.ts";
import { receiptIdSchema, timestampSchema } from "../../shared/index.ts";
import {
  CONFIG_TOKEN_STATE_VALUES,
  slackManifestSyncSchema,
} from "./slack-apps.ts";

// The workspace's own Slack app: the app people link their accounts with
// (`slack_apps.kind = 'link'`), which an admin may also install so that it
// tells members of security events in a direct message.

/**
 * All the bot may do: write, as the app itself. It reads nothing, and a test
 * pins the list. An install that was granted more stays as it is: Slack takes
 * no scope back from a token it issued.
 */
export const SLACK_SYSTEM_BOT_SCOPES = ["chat:write"] as const;

/**
 * `not_installed`: never installed, or an admin disconnected it.
 * `disconnected`: Slack no longer takes the install's token, so somebody
 * removed the app there.
 */
export const SLACK_SYSTEM_APP_STATE_VALUES = [
  "not_installed",
  "connected",
  "disconnected",
] as const;

/** `sending`: queued or on its way. `uncertain`: Slack's answer was lost. */
export const SLACK_SYSTEM_NOTICE_STATUS_VALUES = [
  "sending",
  "sent",
  "failed",
  "uncertain",
] as const;

export const slackSystemAppSchema = z
  .object({
    state: z.enum(SLACK_SYSTEM_APP_STATE_VALUES),
    /** The install, kept while `disconnected`; null when `not_installed`. */
    install: z
      .object({
        team_id: slackIdSchema,
        /** As Slack named the team just now; null when it did not answer. */
        team_name: z.string().min(1).max(255).nullable(),
        installed_at: timestampSchema,
        /** Null when that account is gone. */
        installed_by: displayNameSchema.nullable(),
        /** When Slack was found to refuse the token; null while connected. */
        disconnected_at: timestampSchema.nullable(),
      })
      .strict()
      .nullable(),
    /**
     * How many active members it can reach: counts, never who. Null unless
     * `connected`.
     */
    recipients: z
      .object({
        active: z.int().nonnegative(),
        reachable: z.int().nonnegative(),
      })
      .strict()
      .nullable(),
    /** The latest notice to anyone, without saying whom or what of. */
    last_notice: z
      .object({
        at: timestampSchema,
        status: z.enum(SLACK_SYSTEM_NOTICE_STATUS_VALUES),
      })
      .strict()
      .nullable(),
    /**
     * What the app is called in Slack, or will be once `manifest_sync` has no
     * error. Absent from an API that named it otherwise.
     */
    app_name: z.string().min(1).optional(),
    /**
     * The last check of the app's name in Slack; an `error` means the app may
     * still go by an earlier one. Null before the first.
     */
    manifest_sync: slackManifestSyncSchema.nullable().optional(),
    /** Whether the reader's own linked account can be sent to. */
    reaches_you: z.boolean(),
    /** Only `active` can make or change the app. */
    config_token: z.enum(CONFIG_TOKEN_STATE_VALUES),
  })
  .strict();

/** What the console's callback page read from Slack's redirect. */
export const completeSlackSystemAppInstallRequestSchema = z
  .object({
    state: z.string().regex(/^[A-Za-z0-9_-]{1,512}$/),
    code: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,2048}$/)
      .optional(),
    error: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .optional(),
  })
  .strict()
  .refine((body) => (body.code === undefined) !== (body.error === undefined), {
    message: "exactly one of code and error",
  });

export const completeSlackSystemAppInstallResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();

export const disconnectSlackSystemAppResponseSchema = z
  .object({
    receipt_id: receiptIdSchema,
    /**
     * False when Slack did not take the token back. Werft has dropped it all
     * the same, but it works until the app is removed in Slack.
     */
    token_revoked: z.boolean(),
  })
  .strict();

/** Queued: it goes out within seconds, and `last_notice` says what came of it. */
export const testSlackSystemAppResponseSchema = z
  .object({ status: z.literal("queued") })
  .strict();

export type SlackSystemApp = z.infer<typeof slackSystemAppSchema>;
export type CompleteSlackSystemAppInstallRequest = z.infer<
  typeof completeSlackSystemAppInstallRequestSchema
>;
export type CompleteSlackSystemAppInstallResponse = z.infer<
  typeof completeSlackSystemAppInstallResponseSchema
>;
export type DisconnectSlackSystemAppResponse = z.infer<
  typeof disconnectSlackSystemAppResponseSchema
>;
export type TestSlackSystemAppResponse = z.infer<
  typeof testSlackSystemAppResponseSchema
>;
