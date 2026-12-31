import { z } from "zod";

import {
  personSchema,
  receiptIdSchema,
  timestampSchema,
} from "../shared/index.ts";

export const SECRET_PURPOSE_VALUES = [
  "slack_config_token",
  "slack_signing_secret",
  "slack_client_secret",
  "slack_bot_token",
  // A deleted agent's bot token, kept minutes for its routine cards alone.
  "slack_card_token",
  "github_app_private_key",
  "github_oauth_client_secret",
  "github_app_webhook_secret",
  "github_packages_token",
  "settings_credential",
  "login_client_secret",
  // A replacement for a provider that is on; used once a test sign-in passes.
  "login_client_secret_next",
  // What an administrator's consent to read the company's accounts is asked
  // anew with; it goes when the provider is no longer followed.
  "login_directory_refresh_token",
  // A workspace MCP server's: the person's tokens and the PKCE verifier go
  // on disconnect; the client secret and a static token go with the server.
  "mcp_access_token",
  "mcp_refresh_token",
  "mcp_pkce_verifier",
  "mcp_client_secret",
  "mcp_bearer_token",
  // A service account's key, which renews that connection: it goes with it.
  "mcp_service_account_key",
  // One key field of an API connection, at one level.
  "api_connection_key",
  // What the server's monitoring data is sent with.
  "monitoring_credential",
  // The server's own: the assistant's web addresses are compared with it.
  "web_address_key",
] as const;
export type SecretPurpose = (typeof SECRET_PURPOSE_VALUES)[number];

export const SECRET_VALUE_MIN_LENGTH = 8;
export const SECRET_VALUE_MAX_LENGTH = 4096;
// Printable ASCII without spaces: Slack's tokens and secrets are, and a
// pasted newline or space would otherwise be stored as part of the value.
export const secretValueSchema = z
  .string()
  .min(SECRET_VALUE_MIN_LENGTH)
  .max(SECRET_VALUE_MAX_LENGTH)
  .regex(/^[\x21-\x7e]+$/, "must be printable ASCII without spaces");

export const putSlackSecretRequestSchema = z
  .object({ value: secretValueSchema })
  .strict();

export const slackSecretSummarySchema = z
  .object({
    configured: z.boolean(),
    last4: z.string().length(4).nullable(),
    updated_at: timestampSchema.nullable(),
    /** The console user who last set it; null once that account is gone. */
    updated_by: personSchema.nullable(),
  })
  .strict();

export const putSlackSecretResponseSchema = slackSecretSummarySchema
  .extend({ receipt_id: receiptIdSchema })
  .strict();

export const deleteSlackSecretResponseSchema = z
  .object({ receipt_id: receiptIdSchema })
  .strict();

export type SlackSecretSummary = z.infer<typeof slackSecretSummarySchema>;
export type PutSlackSecretResponse = z.infer<
  typeof putSlackSecretResponseSchema
>;
export type DeleteSlackSecretResponse = z.infer<
  typeof deleteSlackSecretResponseSchema
>;
