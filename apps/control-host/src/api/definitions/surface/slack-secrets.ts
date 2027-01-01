import {
  deleteSlackSecretResponseSchema,
  putSlackConfigTokenResponseSchema,
  putSlackSecretRequestSchema,
  slackConfigTokenSummarySchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_USER_ID } from "../shared.ts";

const EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY = {
  configured: true,
  last4: "a9f3",
  updated_at: "2026-10-23T09:00:00Z",
  updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  urls: {
    redirect_url: "https://werft.example.com/settings/linked-accounts/slack",
    events_url_template: "https://werft.example.com/v1/slack/events/{agent_id}",
  },
  state: "active",
  expires_at: "2026-10-23T21:00:00Z",
  issuer: { user_id: "U0ISSUER", team_id: "T0TEAM" },
};

export const slackSecretsApi = defineApi({
  getSlackConfigToken: {
    method: "get",
    path: "/v1/workspaces/{id}/slack/config-token",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Whether the Slack App Configuration Token is set (owner)",
    description:
      "Says whether a token is set, its last four characters, when it was last set and by whom, when the current access token expires and which Slack user issued it. `state` is `unset`, `active`, or `needs_reentry` when Slack no longer takes the stored token or a rotation's answer was lost: paste a new one. The token itself is never returned. `urls` are the addresses to copy into a Slack app made by hand, computed from the console's public origin (`CONSOLE_ORIGIN`) and fixed paths: `redirect_url` for Sign in with Slack and `events_url_template` with `{agent_id}` for the agent's id, on the events address an owner saved (PUT /v1/slack-settings) when there is one. Each is null when it cannot be computed: no origin, or (events) no saved address and an origin that is not https. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: slackConfigTokenSummarySchema,
      description: "The token's state; never its value.",
      example: EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY,
    },
    errors: [401, 403, 404, 503],
  },
  putSlackConfigToken: {
    method: "put",
    path: "/v1/workspaces/{id}/slack/config-token",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Set or replace the Slack App Configuration Token (owner)",
    description:
      "Paste the refresh token from api.slack.com/apps. It is rotated with Slack at once (`tooling.tokens.rotate`), which proves Slack takes it; the new access and refresh tokens are stored encrypted together and the pasted one is spent. A token Slack refuses changes nothing stored (409 CONFIG_TOKEN_INVALID, `rejected`). When the token belongs to another Slack user than before, `warnings` says so: that user becomes the collaborator of every app made from now on. While someone else is putting in the workspace's first token it answers 503 BACKEND_UNAVAILABLE with `Retry-After`, and the token it was sent is not spent. The response and the `set_slack_secret` receipt carry the last four characters only, and the value is in no log or error. API keys are refused.",
    auth: "session",
    body: putSlackSecretRequestSchema,
    requestExample: { value: "<refresh-token-from-api.slack.com>" },
    success: {
      status: 200,
      schema: putSlackConfigTokenResponseSchema,
      description:
        "Stored; the summary as GET now answers it, the receipt and any warnings.",
      example: {
        ...EXAMPLE_SLACK_CONFIG_TOKEN_SUMMARY,
        receipt_id: EXAMPLE_RECEIPT_ID,
        warnings: [],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["CONFIG_TOKEN_INVALID"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when Slack could not be reached; nothing stored changed.",
    },
    idempotent: false,
  },
  deleteSlackConfigToken: {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/config-token",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Delete the Slack App Configuration Token (owner)",
    description:
      "Deletes the stored token and writes a `delete_slack_secret` receipt with its last four characters. 404 when none is set. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteSlackSecretResponseSchema,
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
