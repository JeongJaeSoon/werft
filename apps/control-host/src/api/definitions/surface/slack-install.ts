import {
  agentIdParamsSchema,
  completeSlackInstallRequestSchema,
  completeSlackInstallResponseSchema,
  SLACK_INSTALL_STATE_TTL_SECONDS,
  startSlackInstallResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_SLACK_APP,
  EXAMPLE_SLACK_AUTHORIZE_URL,
} from "../shared.ts";

export const slackInstallApi = defineApi({
  startSlackInstall: {
    method: "post",
    path: "/v1/agents/{id}/slack/install/start",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Get a single-use link that installs the agent's Slack app",
    description: `Returns Slack's consent URL for the agent's app with a new OAuth \`state\`, valid ${SLACK_INSTALL_STATE_TTL_SECONDS / 60} minutes; every call makes another. The state is bound to the caller, the workspace, the agent and the app, and only that caller can complete it (\`POST /v1/slack/install/complete\`). The app must be \`created\`: none answers 404, one still being created 409 SLACK_APP_CREATING, one being deleted 409 REVISION_CONFLICT. When the config token belongs to the Slack user who made the app, Slack is first asked whether the app still exists (\`apps.manifest.export\`): when Slack says it does not, the answer is 409 SLACK_APP_GONE; when the check fails any other way, or the token is another Slack user's (GET warns with \`config_token_issuer_changed\`), the link is made anyway. The Slack team it must be installed in is the one the workspace's App Configuration Token belongs to (409 CONFIG_TOKEN_INVALID when none is set). An app made in another Slack workspace than that is refused before Slack is asked anything: 409 SLACK_INSTALL_REJECTED with \`error.details.reason_code\` \`token_team_changed\`, \`made_in_team_id\` and \`token_team_id\`. Owners and the agent's managers from a signed-in console; API keys are refused.`,
    auth: "session",
    success: {
      status: 200,
      schema: startSlackInstallResponseSchema,
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `${EXAMPLE_SLACK_AUTHORIZE_URL}&state=<single-use>`,
        expires_at: "2026-10-24T09:10:00Z",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: {
      409: [
        "SLACK_APP_CREATING",
        "SLACK_APP_GONE",
        "SLACK_INSTALL_REJECTED",
        "REVISION_CONFLICT",
        "CONFIG_TOKEN_INVALID",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the agent's app is being deleted.",
      SLACK_INSTALL_REJECTED:
        "Here: the app was made in another Slack workspace than the config token is of.",
    },
    idempotent: false,
  },
  completeSlackInstall: {
    method: "post",
    path: "/v1/slack/install/complete",
    tag: "Agents",
    summary: "Finish installing an agent's Slack app with what Slack returned",
    description:
      "The console's callback page sends the `state` and the `code` (or Slack's `error`) from Slack's redirect, with the agent it is for. The state is spent first, whatever happens next: unknown, spent, expired, or issued to another caller, workspace, agent or app answers 409 SLACK_INSTALL_STATE_INVALID with `error.details.reason_code`. An `error` from Slack (e.g. `access_denied`) answers 409 SLACK_INSTALL_DENIED. The code is exchanged with `oauth.v2.access`; unless the answer names the agent's app, the workspace's Slack team, no enterprise install and every bot scope, nothing is stored (409 SLACK_INSTALL_REJECTED). Then the bot token is sealed under the app (never returned), the install is verified with the token itself (`auth.test` and `bots.info`), the agent's identity is linked, and the steps after an install run; `finalized: false` says those failed and the install stands. Installing again with a new link replaces the bot token and keeps the one install. Every answer carries `Referrer-Policy: no-referrer`. Owners and the agent's managers from a signed-in console; API keys are refused. Storing the token writes an `approve_slack_app` receipt, and a new identity a `link_agent_identity` one. `return_to` is what the approval was started with, null for `POST /v1/agents/{id}/slack/install/start`.",
    auth: "session",
    body: completeSlackInstallRequestSchema,
    requestExample: {
      agent_id: EXAMPLE_AGENT_ID,
      state: "state-from-the-redirect",
      code: "code-from-the-redirect",
    },
    success: {
      status: 200,
      schema: completeSlackInstallResponseSchema,
      description:
        "The app, its verified install, the agent's identity and whether the steps after the install ran.",
      example: {
        slack_app: {
          ...EXAMPLE_SLACK_APP,
          secrets: {
            ...EXAMPLE_SLACK_APP.secrets,
            slack_bot_token: {
              configured: true,
              last4: "a1b2",
              updated_at: "2026-10-24T09:05:00Z",
              updated_by: null,
            },
          },
        },
        installation: {
          id: "3c5e7a9b-1d2f-4a6b-8c0d-2e4f6a8b0c1d",
          app_id: EXAMPLE_SLACK_APP.app_id,
          team_id: "T0A1B2C3D",
          bot_user_id: "U0B1C2D3E",
          status: "verified",
        },
        agent_identity: {
          id: "5e7a9c1b-3d4f-4b6c-8d0e-4f6a8b0c2d3e",
          agent_id: EXAMPLE_AGENT_ID,
          provider: "slack_bot",
          app_id: EXAMPLE_SLACK_APP.app_id,
          team_id: "T0A1B2C3D",
          bot_user_id: "U0B1C2D3E",
          credential_ref: `slack_app:${EXAMPLE_SLACK_APP.id}/slack_bot_token`,
          status: "active",
          revision: 1,
          created_by: "7a9c1e3b-5d6f-4c8d-9e0f-6a8b0c2d4e5f",
          created_at: "2026-10-24T09:05:00Z",
          revoked_at: null,
        },
        receipt_id: "9c1e3a5b-7d8f-4e0a-8b1c-8b0c2d4e6f7a",
        finalized: true,
        warnings: [],
        return_to: "approvals",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_INSTALL_STATE_INVALID",
        "SLACK_INSTALL_DENIED",
        "SLACK_INSTALL_REJECTED",
        "SLACK_INSTALL_CONFLICT",
        "AGENT_IDENTITY_TAKEN",
        "CREDENTIAL_REF_IN_USE",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT:
        "Here: the agent's app changed, or the install was revoked, while it was being installed; start again.",
      BACKEND_UNAVAILABLE: "Also when Slack could not be reached; start again.",
    },
    idempotent: false,
  },
});
