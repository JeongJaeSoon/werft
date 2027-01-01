import {
  githubLinkCallbackRequestSchema,
  githubLinkCallbackResponseSchema,
  linkedAccountParamsSchema,
  listLinkedAccountsResponseSchema,
  receiptAcceptedResponseSchema,
  slackLinkCallbackRequestSchema,
  slackLinkCallbackResponseSchema,
  startGitHubLinkResponseSchema,
  startSlackLinkResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_USER_ID } from "../shared.ts";

export const linkedAccountsApi = defineApi({
  startSlackLink: {
    method: "post",
    path: "/v1/linked-accounts/slack/start",
    tag: "Linked accounts",
    summary: "Start linking the caller's Slack account",
    description:
      "Returns Slack's consent URL and sets a one-time state cookie for the callback, valid ten minutes. Scopes are `openid profile`; no email is requested. The consent is for the workspace's link app; a workspace without one gets it made now with its App Configuration Token (once: concurrent starts share it), unless the installation names a fallback OIDC app. Refused with 409 when the workspace has no verified Slack install, or nothing to link with. API keys are refused.",
    auth: "session",
    success: { status: 200, schema: startSlackLinkResponseSchema },
    errors: [401, 403, 409, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "SLACK_LINK_NOT_CONFIGURED",
        "SLACK_APP_CREATING",
        "REVISION_CONFLICT",
      ],
    },
    idempotent: false,
  },
  slackLinkCallback: {
    method: "post",
    path: "/v1/linked-accounts/slack/callback",
    tag: "Linked accounts",
    summary: "Finish linking with the code Slack returned",
    description:
      "Spends the state cookie, exchanges the code and verifies the id_token, then links the Slack account to the caller and writes a `link_account` receipt. Refused when the account's Slack team is not installed for the workspace, when the account is linked to someone else (never overwritten), or when the caller already linked another account in that team. API keys are refused.",
    auth: "session",
    body: slackLinkCallbackRequestSchema,
    success: { status: 201, schema: slackLinkCallbackResponseSchema },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      409: [
        "SLACK_NOT_INSTALLED",
        "LINK_TEAM_MISMATCH",
        "LINK_TAKEN",
        "LINK_EXISTS",
      ],
    },
    idempotent: false,
  },
  startGitHubLink: {
    method: "post",
    path: "/v1/linked-accounts/github/start",
    tag: "Linked accounts",
    summary: "Start linking the caller's GitHub account",
    description:
      "Returns GitHub's consent URL for the workspace's author GitHub App (its user authorization, not a separate OAuth App) and sets a one-time state cookie for the callback, valid ten minutes. Refused with 409 `GITHUB_LINK_NOT_CONFIGURED` (`reason_code` `github_oauth_unset`) until an owner has registered the author App, GitHub has given its client id, its client secret is set and the console has an origin to be called back on. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: startGitHubLinkResponseSchema,
      description:
        "Where to send the browser; the state cookie is set on this answer.",
      example: {
        authorize_url:
          "https://github.com/login/oauth/authorize?client_id=Iv23liExampleClientId&redirect_uri=https%3A%2F%2Fconsole.example.com%2Fsettings%2Flinked-accounts%2Fgithub&state=3q2-7wE&allow_signup=false",
        expires_at: "2026-10-30T09:10:00Z",
      },
    },
    errors: [401, 403, 409, 503],
    errorCodes: { 409: ["GITHUB_LINK_NOT_CONFIGURED"] },
    idempotent: false,
  },
  githubLinkCallback: {
    method: "post",
    path: "/v1/linked-accounts/github/callback",
    tag: "Linked accounts",
    summary: "Finish linking with the code GitHub returned",
    description:
      "Spends the state cookie, exchanges the code for a user token, reads `GET /user` once for the account's numeric id and login, and drops the token: nothing of it is kept. Links that account to the caller (`external_tenant` `github.com`) and writes a `link_account` receipt. From then on the commits of sessions the caller starts name them as co-author, `Co-authored-by: <login> <id+login@users.noreply.github.com>`. A spent, expired or someone else's state, or a code GitHub refuses, is 400. Refused when the GitHub account is linked to someone else (never overwritten) or the caller already linked a GitHub account. API keys are refused.",
    auth: "session",
    body: named("GitHubLinkCallbackRequest", githubLinkCallbackRequestSchema),
    requestExample: { code: "<code-from-github>", state: "3q2-7wE" },
    success: {
      status: 201,
      schema: named(
        "GitHubLinkCallbackResponse",
        githubLinkCallbackResponseSchema,
      ),
      description: "Linked; the account and the receipt.",
      example: {
        linked_account: {
          id: "0b3f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
          user_id: EXAMPLE_USER_ID,
          provider: "github",
          external_tenant: "github.com",
          external_user_id: "583231",
          external_tenant_name: "GitHub",
          external_user_name: "octocat",
          status: "active",
          verified_at: "2026-10-30T09:01:00Z",
          revision: 1,
          expires_at: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: {
      409: ["GITHUB_LINK_NOT_CONFIGURED", "LINK_TAKEN", "LINK_EXISTS"],
    },
    idempotent: false,
  },
  listLinkedAccounts: {
    method: "get",
    path: "/v1/linked-accounts",
    tag: "Linked accounts",
    summary: "The caller's linked accounts that are active or stale",
    description:
      "Each item's `expires_at` is its provider token's expiry, null when no token is kept (every Slack link). `notice_team` is the Slack team whose linked accounts also get security notices by direct message, absent while the workspace's own Slack app is not installed. `linkable_providers` names the services this workspace is set up to link, so a client can offer only those. API keys are refused.",
    auth: "session",
    success: { status: 200, schema: listLinkedAccountsResponseSchema },
    errors: [401, 403, 503],
  },
  unlinkAccount: {
    method: "delete",
    path: "/v1/linked-accounts/{id}",
    params: linkedAccountParamsSchema,
    parameters: { id: "The linked account's id." },
    tag: "Linked accounts",
    summary: "Unlink one of the caller's accounts",
    description:
      "Revokes the link and writes an `unlink_account` receipt. Input from that Slack account is refused from then on, including input that was already waiting to be processed. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: named("ReceiptAcceptedResponse", receiptAcceptedResponseSchema),
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
