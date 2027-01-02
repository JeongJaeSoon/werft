import {
  completeSlackSystemAppInstallRequestSchema,
  completeSlackSystemAppInstallResponseSchema,
  createSlackAppRequestSchema,
  disconnectSlackSystemAppResponseSchema,
  SLACK_INSTALL_STATE_TTL_SECONDS,
  SLACK_SYSTEM_BOT_SCOPES,
  slackSystemAppSchema,
  startSlackInstallResponseSchema,
  testSlackSystemAppResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_SLACK_APP } from "../shared.ts";

export const slackSystemAppApi = defineApi({
  getSlackSystemApp: {
    method: "get",
    path: "/v1/workspaces/{id}/slack/system-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "The workspace's own Slack app, which sends members notices",
    description:
      "The app members link their Slack accounts with; installed by an owner, it also sends them security notices by direct message. It is no agent: it reads nothing in Slack, and neither an agent nor a routine can send through it. While `connected`, Slack is asked whether the install still works (`auth.test`, waited for at most 3 seconds): a token it says was revoked (`token_revoked`, `account_inactive`) turns the app `disconnected`, with a `disconnect_slack_system_app` receipt that names no person; any other refusal, or no answer, leaves it as it was, with `team_name` null. `recipients` counts the active members and those of them with an active linked account in that team, never who they are. `last_notice` is when the latest notice to anyone went out and how, without whom it was for. `app_name` is what the app is called in Slack, in the primary owner's language: Werft renames it on its own, and while `manifest_sync.error` is set the app may still go by an earlier name. Owners only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: slackSystemAppSchema,
      description:
        "Whether it is installed, whom it reaches and its last send.",
      example: {
        app_name: "Werft Notifications",
        manifest_sync: { error: null, checked_at: "2026-12-16T05:00:00.000Z" },
        state: "connected",
        install: {
          team_id: "T0ACME",
          team_name: "Acme",
          installed_at: "2026-12-16T05:02:00.000Z",
          installed_by: "Jae",
          disconnected_at: null,
        },
        recipients: { active: 5, reachable: 4 },
        last_notice: { at: "2026-12-16T05:02:30.000Z", status: "sent" },
        reaches_you: true,
        config_token: "active",
      },
    },
    errors: [401, 403, 404, 503],
  },
  startSlackSystemAppInstall: {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/install",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Get a single-use link that installs the workspace's own Slack app",
    description: `Makes the app when the workspace has none, else sends it this build's manifest (name, closed message box, the bot scope ${SLACK_SYSTEM_BOT_SCOPES.map((scope) => `\`${scope}\``).join(" and ")} alone), and sets its icon; an icon Slack does not take stops nothing. An app that was removed in Slack is deleted here and made again. Linked accounts stay as they are throughout. Returns Slack's consent URL with a new OAuth \`state\`, valid ${SLACK_INSTALL_STATE_TTL_SECONDS / 60} minutes and bound to the caller, the workspace and the app. The team it must be installed in is the one the workspace's App Configuration Token belongs to (409 CONFIG_TOKEN_INVALID when none works). An earlier creation whose answer was lost answers 409 SLACK_APP_CREATING with \`uncertain: true\`; \`replace_uncertain\` gives it up. Owners only; API keys are refused.`,
    auth: "session",
    body: createSlackAppRequestSchema,
    requestExample: {},
    success: {
      status: 200,
      schema: startSlackInstallResponseSchema,
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `https://slack.com/oauth/v2/authorize?client_id=${EXAMPLE_SLACK_APP.client_id}&state=<single-use>`,
        expires_at: "2026-12-16T05:10:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_APP_CREATING",
        "SLACK_INSTALL_REJECTED",
        "REVISION_CONFLICT",
        "CONFIG_TOKEN_INVALID",
        "SLACK_LINK_NOT_CONFIGURED",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the app was deleted or replaced meanwhile.",
      SLACK_INSTALL_REJECTED:
        "Here: Slack refused the manifest (`error.details.slack_error`), or the app was made in another Slack workspace than the config token is of (`error.details.reason_code` `token_team_changed`).",
    },
    idempotent: false,
  },
  completeSlackSystemAppInstall: {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/install/complete",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Finish installing the workspace's own Slack app",
    description:
      "The console's callback page sends the `state` and the `code` (or Slack's `error`) from Slack's redirect. The state is spent first, whatever happens next: unknown, spent, expired, or issued to another caller, workspace or app, or for an agent's app, answers 409 SLACK_INSTALL_STATE_INVALID with `error.details.reason_code`. An `error` from Slack answers 409 SLACK_INSTALL_DENIED. The code is exchanged with `oauth.v2.access`; unless the answer names this app, the workspace's Slack team, no enterprise install and both bot scopes, and `auth.test` takes the token there, nothing is stored (409 SLACK_INSTALL_REJECTED). The bot token is then sealed under the app (never returned) with an `install_slack_system_app` receipt; notices of what happens from then on go out by direct message. Every answer carries `Referrer-Policy: no-referrer`. Owners only; API keys are refused.",
    auth: "session",
    body: completeSlackSystemAppInstallRequestSchema,
    requestExample: {
      state: "state-from-the-redirect",
      code: "code-from-the-redirect",
    },
    success: {
      status: 200,
      schema: completeSlackSystemAppInstallResponseSchema,
      description: "Installed; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_INSTALL_STATE_INVALID",
        "SLACK_INSTALL_DENIED",
        "SLACK_INSTALL_REJECTED",
        "SLACK_INSTALL_CONFLICT",
        "REVISION_CONFLICT",
      ],
    },
    errorNotes: {
      REVISION_CONFLICT: "Here: the app was deleted meanwhile.",
    },
    idempotent: false,
  },
  disconnectSlackSystemApp: {
    method: "delete",
    path: "/v1/workspaces/{id}/slack/system-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Stop the workspace's own Slack app from sending notices",
    description:
      "Ends the install and drops the bot token here, then gives the token back to Slack once (`auth.revoke`): `token_revoked` false says Slack did not take it, and it works until the app is removed in Slack. The app itself and the members' linked accounts stay, so accounts can still be linked. When another owner does it the primary owner is told, by a last direct message and in the console. Notices show in the console alone from then on. 409 SLACK_NOT_INSTALLED when it is not installed. Writes a `disconnect_slack_system_app` receipt. Owners only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: disconnectSlackSystemAppResponseSchema,
      description:
        "Disconnected; the receipt and whether Slack took the token back.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID, token_revoked: true },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  testSlackSystemApp: {
    method: "post",
    path: "/v1/workspaces/{id}/slack/system-app/test-notice",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Send yourself a test notice through the workspace's own Slack app",
    description:
      "Queues one direct message to the caller's own linked Slack account and to nobody else; it goes out within seconds, and `last_notice` of the app says what came of it. 409 SLACK_NOT_INSTALLED when it cannot: `error.details.reason_code` `not_connected` (the app is not installed) or `not_linked` (the caller has no active linked account in its team). Owners only; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: testSlackSystemAppResponseSchema,
      description: "Queued; `last_notice` says what came of it.",
      example: { status: "queued" },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["SLACK_NOT_INSTALLED"] },
    idempotent: false,
  },
});
