import {
  githubSettingsResponseSchema,
  putGitHubOAuthClientSecretRequestSchema,
  putGitHubOAuthClientSecretResponseSchema,
  putGitHubSettingsRequestSchema,
  putGitHubUserLinkAppRequestSchema,
  putGitHubUserLinkAppResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

const EXAMPLE_GITHUB_CONNECTION = {
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  role: "author",
  name: "werft-agent",
  app_id: 123456,
  html_url: "https://github.com/apps/werft-agent",
  owner: { login: "acme", type: "organization" },
  permissions: {
    contents: "write",
    pull_requests: "write",
    actions: "write",
    metadata: "read",
  },
  key_status: "ok",
  installations: [
    {
      id: 4242,
      account: "acme",
      account_type: "organization",
      status: "approval_pending",
      detail: {
        connection_id: "019a0000-0000-7000-8000-0000000000b1",
        role: "author",
        account_id: 9919,
        permissions: {
          contents: "write",
          pull_requests: "write",
          metadata: "read",
        },
        approval: "pending",
        repository_count: 37,
        repository_selection: "selected",
        html_url:
          "https://github.com/organizations/acme/settings/installations/4242",
        created_at: "2026-10-01T09:00:00.000Z",
        suspended_at: null,
      },
    },
  ],
  installations_read_at: "2026-11-02T09:00:00.000Z",
  check: { state: "ok", checked_at: "2026-11-02T09:00:00.000Z" },
};

export const githubSettingsApi = defineApi({
  getGitHubSettings: {
    method: "get",
    path: "/v1/workspaces/{id}/github-settings",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "The workspace's GitHub ceiling (members)",
    description:
      "What the workspace lets its agents turn on beyond writing a pull request: `workflows`, `actions`, `checks`, `issues`, `review`. Until an owner saves the ceiling (`revision` 0 until then) it reads the default: `workflows` and `checks` on (workflow files and CI results), the rest off. `merge` lets an agent whose own settings turn it on too merge the pull request a person asked it to, whoever opened that one; it reads false when a stored ceiling lacks it, and GitHub's branch protection and required checks still apply. An agent's settings may turn a feature on only under the ceiling, and every GitHub token is cut to the ceiling again when it is issued. `agents_using` counts, per feature, agents with GitHub on whose active settings turn it on; sessions still running earlier settings are not counted. `connections` lists every registered App (author ones first; a role may have several) with its `name`, `app_id`, the `owner` account GitHub names, the `permissions` it asks for, `key_status`, and where it is installed: each installation's `account`, `account_type` and `status` (`suspended`, `approval_pending` when the account has not approved every permission the App asks for, `unknown` before the App's permissions were read or when the list could not be read now, else `active`). Installations are read from GitHub with each App's own key on every request, so one App failing does not hide another's: its `check` is `failed` with `reason_code` (`github_unavailable` or `github_app_auth_failed`), its `installations` is the last list read for that App with each `status` `unknown` (empty when none was ever read), and `installations_read_at` says when that list was read (null when never). An App whose stored key this server cannot open (sealed under another master key) is still listed and GitHub is not asked: `key_status` `unknown`, `check` `failed` with `github_app_auth_failed`, until its key is put again. An installation's `detail` (connection, account id, approved permissions, `approval`, `repository_count` for the first 20 when read now, `repository_selection`, its settings page, `created_at`, `suspended_at`, and `connected`: who finished installing it from the console and when, null when not recorded) is given to owners only; a member reads null, as for a connection's `name`, `app_id` and `html_url` and for `oauth.client_id`. `apps` has each role's App permissions as last read from GitHub; it reads null for a role with several Apps, so read `connections`. Any member signed in to the console reads it; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: named("GitHubSettingsResponse", githubSettingsResponseSchema),
      description: "The ceiling and who uses it.",
      example: {
        ceiling: {
          workflows: false,
          actions: true,
          checks: false,
          issues: false,
          review: false,
          merge: false,
        },
        revision: 3,
        agents_using: {
          workflows: 0,
          actions: 2,
          checks: 0,
          issues: 0,
          review: 0,
        },
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
        connections: [EXAMPLE_GITHUB_CONNECTION],
        apps: {
          author: {
            permissions: {
              contents: "write",
              pull_requests: "write",
              actions: "write",
              metadata: "read",
            },
          },
          reviewer: null,
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  putGitHubSettings: {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Change the workspace's GitHub ceiling (owner)",
    description:
      "Replaces the ceiling. `revision` is the one last read; a stale one is 409 `REVISION_CONFLICT` and nothing changes. Lowering a feature refuses it from the next GitHub token on (409 `GITHUB_REFUSED` `over_workspace_ceiling`), for sessions of all settings that turn it on; raising it lets the same settings use it again. `merge` is read on every merge call, so turning it on needs no new agent settings and applies from the next call, and turning it off refuses the next call before GitHub is called (the `merge_pull_request` tool answers `github_refused` with `details.reason_code` `merge_off`); a body without `merge` leaves it as it is. An agent merges only with its own `features.merge` on as well (`PUT /v1/agents/{id}/github/settings`); the refusal's `details.off_in` (`agent`, `ceiling` or `both`) names the side that is off. Writes a `set_github_ceiling` receipt with the ceiling before and after. API keys are refused.",
    auth: "session",
    body: putGitHubSettingsRequestSchema,
    requestExample: {
      ceiling: {
        workflows: false,
        actions: true,
        checks: false,
        issues: false,
        review: false,
        merge: true,
      },
      revision: 2,
    },
    success: {
      status: 200,
      schema: named("GitHubSettingsResponse", githubSettingsResponseSchema),
      description: "Stored; the settings as GET now answers them.",
      example: {
        ceiling: {
          workflows: false,
          actions: true,
          checks: false,
          issues: false,
          review: false,
          merge: true,
        },
        revision: 3,
        agents_using: {
          workflows: 0,
          actions: 2,
          checks: 0,
          issues: 0,
          review: 0,
        },
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
        connections: [EXAMPLE_GITHUB_CONNECTION],
        apps: { author: { permissions: null }, reviewer: null },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  putGitHubOAuthClientSecret: {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings/oauth-client-secret",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Set the author App's client secret for user linking (owner)",
    description:
      "Stores the client secret of the author GitHub App people link their accounts with (`oauth.connection_id`), made in GitHub under the App's settings, so people can link their GitHub account. It is kept encrypted like the App's private key and never returned, logged or echoed; the answer carries only whether one is set. Setting it again replaces it. Registering a different App, or deleting the author App, drops it. Refused with 409 `GITHUB_LINK_NOT_CONFIGURED` (`reason_code` `no_author_app`) while the workspace has no author App. `client_id` names the App the secret was made for, as `oauth.client_id` showed it; when the author App's client id is another one by the time the secret is stored (the App was replaced meanwhile), nothing is stored and the answer is 409 `REVISION_CONFLICT` (`reason_code` `github_app_changed`). Writes a `set_github_app` receipt with the secret's last four characters. Does not change the ceiling's `revision`. API keys are refused.",
    auth: "session",
    body: putGitHubOAuthClientSecretRequestSchema,
    requestExample: {
      client_id: "Iv23liExampleClientId",
      client_secret: "<client-secret-from-github>",
    },
    success: {
      status: 200,
      schema: putGitHubOAuthClientSecretResponseSchema,
      description: "Stored; the receipt and the user-linking state.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        oauth: {
          client_id: "Iv23liExampleClientId",
          client_secret_set: true,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_LINK_NOT_CONFIGURED", "REVISION_CONFLICT"] },
    idempotent: false,
  },
  putGitHubUserLinkApp: {
    method: "put",
    path: "/v1/workspaces/{id}/github-settings/user-link-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Choose the author App people link their GitHub accounts with (owner)",
    description:
      "Names the author connection (`connection_id`) whose OAuth client people link their accounts with. The client secret belongs to that connection: after a change, `oauth.client_secret_set` is that connection's, so a secret may need setting again (`PUT …/oauth-client-secret`). A link started before the change cannot finish with the old connection's state. A reviewer connection is 400 `role_mismatch`; an unknown one 404. Writes a `set_github_app` receipt with the connection before and after; `receipt_id` is null when nothing changed. API keys are refused.",
    auth: "session",
    body: putGitHubUserLinkAppRequestSchema,
    requestExample: { connection_id: "019a0000-0000-7000-8000-0000000000c9" },
    success: {
      status: 200,
      schema: putGitHubUserLinkAppResponseSchema,
      description: "Stored; the receipt and the user-linking state.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        oauth: {
          connection_id: "019a0000-0000-7000-8000-0000000000c9",
          client_id: "Iv23liExampleClientId",
          client_secret_set: false,
          callback_url:
            "https://console.example.com/settings/linked-accounts/github",
        },
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});
