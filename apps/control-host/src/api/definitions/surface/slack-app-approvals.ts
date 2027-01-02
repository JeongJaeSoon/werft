import {
  agentIdParamsSchema,
  listSlackAppApprovalsQuerySchema,
  listSlackAppApprovalsResponseSchema,
  SLACK_APP_APPROVALS_PAGE_SIZE,
  startSlackAppApprovalRequestSchema,
  startSlackInstallResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SLACK_APP, EXAMPLE_SLACK_AUTHORIZE_URL } from "../shared.ts";

const EXAMPLE_SLACK_APP_APPROVAL = {
  slack_app_id: EXAMPLE_SLACK_APP.id,
  agent: { id: EXAMPLE_SLACK_APP.agent_id, name: "Release notes" },
  team_name: "Platform",
  state: "needs_approval",
  missing_features: [{ feature: "reactions", scopes: ["reactions:write"] }],
  last_started: null,
  last_approved: {
    at: "2026-10-24T09:05:00Z",
    by: {
      user_id: "7a9c1e3b-5d6f-4c8d-9e0f-6a8b0c2d4e5f",
      display_name: "Mina Park",
    },
  },
};

export const slackAppApprovalsApi = defineApi({
  listSlackAppApprovals: {
    method: "get",
    path: "/v1/workspaces/{id}/slack/app-approvals",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "List which agent apps need a new approval in Slack",
    description: `The installed agent apps the caller can approve, ${SLACK_APP_APPROVALS_PAGE_SIZE} per page: all of them for a workspace owner, and for anyone else those of the agents they administer. \`state\` is \`needs_approval\` when a feature lacks a scope, \`unfinished\` when someone went to Slack for it after the last approval and has not come back approved, and \`approved\` otherwise. They come in that order, and within a state the agent people talked to last comes first. \`q\` searches agent and managing team names, \`state\` takes one state or \`left\` for the first two, and \`feature\` keeps the apps that lack a scope of that feature. \`total\` counts what the filters match; \`counts\`, \`missing_features\`, \`next\` and \`last_approved\` cover every app the caller can approve. An approval starts at \`POST /v1/agents/{id}/slack/app/approval/start\`, and only while \`config_token\` is \`active\`. Someone who administers no agent is refused with 403, and so are API keys.`,
    auth: "session",
    query: listSlackAppApprovalsQuerySchema,
    success: {
      status: 200,
      schema: listSlackAppApprovalsResponseSchema,
      description: "A page of apps, and what is left over all of them.",
      example: {
        items: [EXAMPLE_SLACK_APP_APPROVAL],
        total: 1,
        counts: { needs_approval: 1, unfinished: 0, approved: 4 },
        missing_features: [
          { feature: "reactions", scopes: ["reactions:write"], apps: 1 },
        ],
        next: EXAMPLE_SLACK_APP_APPROVAL,
        last_approved: EXAMPLE_SLACK_APP_APPROVAL.last_approved,
        config_token: "active",
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  startSlackAppApproval: {
    method: "post",
    path: "/v1/agents/{id}/slack/app/approval/start",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Get a single-use link that approves the agent's Slack app again",
    description:
      "For an installed app that needs scopes it was not granted. Sends Slack the app's manifest with everything this build needs, and once Slack took it returns the same consent URL as `POST /v1/agents/{id}/slack/install/start`, under the same rules. When Slack refuses the manifest or does not answer, there is no link and nothing is recorded, so the request can be made again. `return_to` names the console page the person goes back to, `approvals` or `agent`; `POST /v1/slack/install/complete` answers it, also in `error.details` when the approval failed. Writes a `start_slack_app_approval` receipt. Owners and the agent's managers from a signed-in console; API keys are refused.",
    auth: "session",
    body: startSlackAppApprovalRequestSchema,
    requestExample: { return_to: "approvals" },
    success: {
      status: 200,
      schema: startSlackInstallResponseSchema,
      description: "Where the browser goes next, and when the link expires.",
      example: {
        authorize_url: `${EXAMPLE_SLACK_AUTHORIZE_URL}&state=<single-use>`,
        expires_at: "2026-10-24T09:10:00Z",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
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
      SLACK_INSTALL_REJECTED:
        "Here: the app was made in another Slack workspace than the config token is of.",
      REVISION_CONFLICT:
        "Here: the agent's app is being deleted, or was deleted while Slack was asked.",
      BACKEND_UNAVAILABLE:
        "Also without an https events address, or when Slack refuses or loses the manifest update.",
    },
    idempotent: false,
  },
});
