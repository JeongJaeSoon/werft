import {
  completeGitHubAppManifestRequestSchema,
  completeGitHubAppManifestResponseSchema,
  completeGitHubInstallationRequestSchema,
  completeGitHubInstallationResponseSchema,
  deleteGitHubAppResponseSchema,
  GITHUB_APP_MANIFEST_STATE_TTL_SECONDS,
  GITHUB_INSTALLATION_STATE_TTL_SECONDS,
  getGitHubAppResponseSchema,
  githubAppRoleParamsSchema,
  githubConnectionParamsSchema,
  listGitHubAppsResponseSchema,
  postGitHubAppRequestSchema,
  putGitHubAppRequestSchema,
  putGitHubAppResponseSchema,
  putGitHubAppWebhookSecretRequestSchema,
  putGitHubAppWebhookSecretResponseSchema,
  startGitHubAppManifestRequestSchema,
  startGitHubAppManifestResponseSchema,
  startGitHubInstallationResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID, EXAMPLE_USER_ID } from "../shared.ts";

const EXAMPLE_AUTHOR_GITHUB_APP = {
  app_id: 123456,
  slug: "acme-agents",
  name: "Acme agents",
  html_url: "https://github.com/apps/acme-agents",
  private_key: {
    updated_at: "2026-10-30T09:00:00Z",
    updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  },
  created_at: "2026-10-30T09:00:00Z",
  updated_at: "2026-10-30T09:00:00Z",
};

const EXAMPLE_REVIEWER_GITHUB_APP = {
  role: "reviewer",
  app_id: 234567,
  slug: "acme-reviewer",
  name: "Acme reviewer",
  html_url: "https://github.com/apps/acme-reviewer",
  private_key: {
    updated_at: "2026-10-30T09:00:00Z",
    updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
  },
  created_at: "2026-10-30T09:00:00Z",
  updated_at: "2026-10-30T09:00:00Z",
  permissions: {
    contents: "read",
    metadata: "read",
    pull_requests: "write",
  },
  permissions_checked_at: "2026-10-30T09:00:00Z",
  warnings: [],
};

const GITHUB_APPS_ROLE_PARAMETER =
  "A GitHub App role, or the id of one connection of a role.";

export const githubAppApi = defineApi({
  getGitHubApp: {
    method: "get",
    path: "/v1/workspaces/{id}/github-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "The workspace's GitHub App and where it is installed (owner)",
    description:
      "The App registered in the console (its id, name and page, and when and by whom the private key was last set; never the key), then GitHub's answer for it now, asked with the App's own JWT: its installations, and for each catalog repository written as `auth: { kind: github_app }` the installation that covers it (null when the App is not installed there). `check` is null with no App registered, and `failed` when GitHub did not answer (`github_unreachable`) or refused the App (`github_rejected`: a revoked key or a deleted App). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getGitHubAppResponseSchema,
      description: "The App and its installations; never the private key.",
      example: {
        github_app: EXAMPLE_AUTHOR_GITHUB_APP,
        check: { state: "ok" },
        installations: [
          {
            id: 7654321,
            account: "acme",
            repository_selection: "selected",
            html_url:
              "https://github.com/organizations/acme/settings/installations/7654321",
          },
        ],
        repositories: [
          {
            id: "app",
            url: "https://github.com/acme/app.git",
            installation_id: 7654321,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  putGitHubApp: {
    method: "put",
    path: "/v1/workspaces/{id}/github-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Register or replace the workspace's GitHub App (owner)",
    description:
      "The author App's route; `…/github-apps/author` is the same. Takes the App's id and the private key GitHub issued for it (the PEM file's text). The key must be an RSA private key (400 `invalid_private_key`), and GitHub must accept a JWT signed with it for that id (400 `github_app_rejected`); only then is it stored, encrypted under the master key, with the App's name and page as GitHub reports them. A workspace has one author App: this replaces the one before, and repositories written as `auth: { kind: github_app }` use the new one from their next token. Writes a `set_github_app` receipt naming the App id. The key is in no response, receipt, log or error. API keys are refused.",
    auth: "session",
    body: putGitHubAppRequestSchema,
    requestExample: {
      app_id: 123456,
      private_key: "<the .pem file GitHub downloaded>",
    },
    success: {
      status: 200,
      schema: putGitHubAppResponseSchema,
      description: "Stored; the App as GET now answers it, and the receipt.",
      example: {
        github_app: EXAMPLE_AUTHOR_GITHUB_APP,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
      GITHUB_APP_CONFLICT: "Here: `same_app`, the reviewer App is this App.",
    },
    idempotent: false,
  },
  deleteGitHubApp: {
    method: "delete",
    path: "/v1/workspaces/{id}/github-app",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Remove the workspace's GitHub App (owner)",
    description:
      "Deletes the App and its private key and writes a `delete_github_app` receipt. Repositories written as `auth: { kind: github_app }` can no longer be cloned, pushed to or get pull requests until an App is registered again. The App stays on GitHub. 404 when none is registered. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteGitHubAppResponseSchema,
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  getWorkspaceGitHubApp: {
    method: "get",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    params: githubAppRoleParamsSchema,
    parameters: { role: GITHUB_APPS_ROLE_PARAMETER },
    tag: "Workspace settings",
    summary:
      "One of the workspace's GitHub Apps and where it is installed (owner)",
    description:
      "`role` is `author` (the App that clones, pushes and opens pull requests; `…/github-app` is the same) or `reviewer` (an optional second App that only submits pull request reviews, since GitHub refuses an approval from the App that opened the pull request), served while the role has at most one connection (else 409 `GITHUB_APP_CONFLICT` `ambiguous_role`), or a connection id (`GET …/github-apps` lists them; 404 for one not the workspace's). `usage` says what removing it affects: repositories pinned to it, agents with GitHub on whose active settings name one, sessions not ended on one, and whether people link their accounts with it. Answers as `GET …/github-app` does for that role's App: the App as registered, its permissions as GitHub reports them now, its installations, and for each catalog repository written as `auth: { kind: github_app }` the installation that covers it and what that installation grants (`installation_permissions`; it trails the App's own permissions until an owner approves a raise on GitHub). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getGitHubAppResponseSchema,
      description: "The App and its installations; never the private key.",
      example: {
        github_app: EXAMPLE_REVIEWER_GITHUB_APP,
        check: { state: "ok" },
        installations: [
          {
            id: 7654322,
            account: "acme",
            repository_selection: "selected",
            html_url:
              "https://github.com/organizations/acme/settings/installations/7654322",
          },
        ],
        repositories: [
          {
            id: "app",
            url: "https://github.com/acme/app.git",
            installation_id: 7654322,
            installation_permissions: {
              contents: "read",
              metadata: "read",
              pull_requests: "write",
            },
          },
        ],
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
  },
  putWorkspaceGitHubApp: {
    method: "put",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    params: githubAppRoleParamsSchema,
    parameters: { role: GITHUB_APPS_ROLE_PARAMETER },
    tag: "Workspace settings",
    summary: "Register or replace one of the workspace's GitHub Apps (owner)",
    description:
      "Takes the App's id and private key as `PUT …/github-app` does, checks the key with GitHub the same way, and stores it. `role` is a role or a connection id. A role registers the role's first connection, or replaces it while the role has exactly one; with several it is 409 `GITHUB_APP_CONFLICT` `ambiguous_role` (name one by id, or add with `POST …/github-apps`). Replacing it with another App drops the repository pins it held (`pins_cleared`). A connection id rotates that connection's key: the `app_id` must be its App (400 `app_id_mismatch`). Each connection has its own key: changing one never touches another. One App is one connection in a workspace, whatever the role (409 `same_app`), and a reviewer App needs an author App first (409 `no_author_app`); both are decided under the workspace's lock. A reviewer App needs `pull_requests: write` and `contents`, `metadata` read; wider permissions are kept and listed in `warnings`. Writes a `set_github_app` receipt naming the App id and role. The key is in no response, receipt, log or error. API keys are refused.",
    auth: "session",
    body: putGitHubAppRequestSchema,
    requestExample: {
      app_id: 234567,
      private_key: "[REDACTED]",
    },
    success: {
      status: 200,
      schema: putGitHubAppResponseSchema,
      description: "Stored; the App as GET now answers it, and the receipt.",
      example: {
        github_app: EXAMPLE_REVIEWER_GITHUB_APP,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
    },
    idempotent: false,
  },
  startGitHubAppManifest: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/author/manifest",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Start making the author GitHub App from a manifest (owner)",
    description: `Returns the manifest for a new author App and the GitHub URL the browser form-POSTs it to (field \`manifest\`), with a new single-use \`state\` in that URL, valid ${GITHUB_APP_MANIFEST_STATE_TTL_SECONDS / 60} minutes and bound to the caller and the workspace. \`owner\` picks an organization (its owners can create the App) or the caller's own account; a private App (\`public: false\`, the default) installs only on that account. The manifest asks for \`contents\`, \`pull_requests\` and \`workflows\` write and \`metadata\`, \`checks\` and \`actions\` read (editing workflow files and reading CI); \`actions: true\` asks for \`actions\` write instead, to run workflows directly; its webhook is off, its redirect is the console's \`/settings/workspace/integrations/github/new-app\` and its callback the account-link page. The App it makes is always another author connection, beside any registered: \`replace\` is ignored, and moving to the new App is removing the old connection afterwards. API keys are refused.`,
    auth: "session",
    body: startGitHubAppManifestRequestSchema,
    requestExample: {
      owner: { kind: "organization", login: "acme" },
      public: false,
      actions: false,
    },
    success: {
      status: 200,
      schema: startGitHubAppManifestResponseSchema,
      description:
        "Where the browser posts the manifest, and when the state expires.",
      example: {
        action_url:
          "https://github.com/organizations/acme/settings/apps/new?state=<single-use>",
        manifest: '{"name":"werft-acme-1a2b","public":false}',
        expires_at: "2026-11-01T10:00:00Z",
      },
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when the API runs without CONSOLE_ORIGIN (`console_origin_unset`).",
    },
    idempotent: false,
  },
  completeGitHubAppManifest: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/author/manifest/complete",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Finish making the author GitHub App with what GitHub returned",
    description:
      "The console's callback page sends the `code` and `state` from GitHub's redirect. The state is spent first: unknown, spent, expired, or issued to another caller or workspace answers 400 `BAD_REQUEST` `state_invalid`. The code is exchanged once with `POST /app-manifests/{code}/conversions` (400 `code_rejected` when GitHub refuses it, 503 `github_unreachable` when it cannot be reached; never retried). The App is stored as another author connection, with its private key, in one transaction with a `set_github_app` receipt (`source: manifest`); its OAuth client secret is kept only when it becomes the connection people link their accounts with (the workspace had no author connection), and the webhook secret is not kept. If storing fails, 503 `store_failed`, naming the App made on GitHub in `details.app_id` and `details.html_url`. No key, secret or code is in any response, receipt or log, and every answer carries `Referrer-Policy: no-referrer`. API keys are refused.",
    auth: "session",
    body: completeGitHubAppManifestRequestSchema,
    requestExample: {
      code: "code-from-the-redirect",
      state: "state-from-the-redirect",
    },
    success: {
      status: 200,
      schema: completeGitHubAppManifestResponseSchema,
      description:
        "Stored; the App, where it is installed next, and the receipt.",
      example: {
        github_app: {
          role: "author",
          app_id: 234568,
          slug: "werft-acme-1a2b",
          name: "werft-acme-1a2b",
          html_url: "https://github.com/apps/werft-acme-1a2b",
          private_key: {
            updated_at: "2026-11-01T09:05:00Z",
            updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
          },
          created_at: "2026-11-01T09:05:00Z",
          updated_at: "2026-11-01T09:05:00Z",
          permissions: {
            contents: "write",
            metadata: "read",
            pull_requests: "write",
          },
          permissions_checked_at: "2026-11-01T09:05:00Z",
          warnings: [],
        },
        install_url:
          "https://github.com/apps/werft-acme-1a2b/installations/new",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`), or the App could not be stored (`store_failed`).",
    },
    idempotent: false,
  },
  startGitHubInstallation: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/{connectionId}/installations/start",
    params: githubConnectionParamsSchema,
    parameters: { connectionId: "The GitHub App connection's id." },
    tag: "Workspace settings",
    summary: "Start installing a connection's GitHub App on an account (owner)",
    description: `Returns the App's \`/installations/new\` page with a new single-use \`state\`, valid ${GITHUB_INSTALLATION_STATE_TTL_SECONDS / 60} minutes and bound to the caller, the workspace and the connection; only its SHA-256 is stored. GitHub sends the browser back to the App's setup URL with \`installation_id\` and the state, and \`POST …/github-apps/installations/complete\` records who connected it. 404 for a connection not the workspace's. API keys are refused.`,
    auth: "session",
    success: {
      status: 200,
      schema: startGitHubInstallationResponseSchema,
      description:
        "Where the browser installs the App, and when the state expires.",
      example: {
        install_url:
          "https://github.com/apps/werft-acme-1a2b/installations/new?state=<single-use>",
        expires_at: "2026-11-02T10:00:00Z",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  completeGitHubInstallation: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/installations/complete",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Record who connected a GitHub App installation from the console",
    description:
      "The console's setup page sends the `state` and `installation_id` GitHub's setup URL redirect carried. The state is spent first: unknown, spent, expired, issued to another caller or workspace, or for a connection that was removed or now holds another App answers 400 `BAD_REQUEST` `state_invalid`. The installation is read with the state's App's JWT (`GET /app/installations/{id}`): one that App does not have is 404 `installation_not_found`, and GitHub not answering is 502 `GITHUB_UNAVAILABLE` (`github_unavailable` or `github_app_auth_failed`). The caller and the time are recorded only when GitHub made the installation after the state, and only once: an installation that existed before, or already has someone recorded, answers `recorded: false` and keeps what it has. The setup URL's values can be forged, so the record is what `GET …/github-settings` shows as `detail.connected` and decides no access. Every answer carries `Referrer-Policy: no-referrer`. API keys are refused.",
    auth: "session",
    body: completeGitHubInstallationRequestSchema,
    requestExample: {
      state: "state-from-the-redirect",
      installation_id: 7654323,
    },
    success: {
      status: 200,
      schema: completeGitHubInstallationResponseSchema,
      description:
        "The installation's connection, and whether it was recorded now.",
      example: {
        connection_id: "6f1b8c1e-3a4d-4f0a-9c7e-2b5d8e9f0a1b",
        installation_id: 7654323,
        recorded: true,
      },
    },
    errors: [400, 401, 403, 404, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  putWorkspaceGitHubAppWebhookSecret: {
    method: "put",
    path: "/v1/workspaces/{id}/github-apps/{role}/webhook-secret",
    params: githubAppRoleParamsSchema,
    parameters: { role: GITHUB_APPS_ROLE_PARAMETER },
    tag: "Workspace settings",
    summary:
      "Store the push webhook secret of one of the workspace's GitHub Apps (owner)",
    description:
      "For an App added with its key, or made before this server had a public address: the manager sets the App's webhook on GitHub to the URL the App's `webhook.url` shows, turns on the push event, and enters the same secret here. An App made from the console's manifest while a webhook address is saved (PUT /v1/github-webhook-settings) already has both. `role` is a role or a connection id, as for PUT …/github-apps/{role}. The secret is sealed like the App's key and is in no response, receipt, log or error; a push delivery is read only when a stored secret of its App verifies `X-Hub-Signature-256`. Writes a `set_github_app` receipt with `purpose: webhook_secret`. API keys are refused.",
    auth: "session",
    body: putGitHubAppWebhookSecretRequestSchema,
    requestExample: { secret: "the-same-string-entered-on-github" },
    success: {
      status: 200,
      schema: putGitHubAppWebhookSecretResponseSchema,
      description: "Stored.",
      example: { secret_set: true, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    idempotent: false,
  },
  receiveWorkspaceGitHubAppWebhook: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps/{role}/webhook-secret",
    params: githubAppRoleParamsSchema,
    parameters: { role: GITHUB_APPS_ROLE_PARAMETER },
    tag: "Workspace settings",
    summary:
      "Make a webhook secret and set it on GitHub for one of the workspace's Apps (owner)",
    description:
      "Makes a secret, sets it with the saved webhook address on the App (`PATCH /app/hook/config` with the App's own JWT, content type JSON), then stores it, replacing any secret before. It is in no response, receipt, log or error. GitHub comes first: what it refuses changes nothing (400 `github_rejected`, `url_refused` or `key_unreadable`; 503 `github_unreachable`, after which GitHub may hold the new secret). When storing fails afterwards, the App's deliveries are refused until this is called again, which sets a new secret in both places. Whoever received the App's webhook before no longer does. GitHub has no call that says whether the App's webhook is active, nor one that turns it on: an owner checks that in the App's settings. 409 `GITHUB_APP_CONFLICT`: `app_shared` when another workspace connects the App (enter its secret with PUT instead), `webhook_url_unset` while no address is saved (PUT /v1/github-webhook-settings), `webhook_moved` when the webhook was changed at the same time. `role` is a role or a connection id. Writes a `set_github_app` receipt with `purpose: webhook_secret`. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: putGitHubAppWebhookSecretResponseSchema,
      description: "Set on GitHub and stored.",
      example: { secret_set: true, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    idempotent: false,
  },
  deleteWorkspaceGitHubApp: {
    method: "delete",
    path: "/v1/workspaces/{id}/github-apps/{role}",
    params: githubAppRoleParamsSchema,
    parameters: { role: GITHUB_APPS_ROLE_PARAMETER },
    tag: "Workspace settings",
    summary: "Remove one of the workspace's GitHub Apps (owner)",
    description:
      "Deletes a connection and its private key and writes a `delete_github_app` receipt naming the role. `role` is a role while it has exactly one connection (else 409 `GITHUB_APP_CONFLICT` `ambiguous_role`), or a connection id. Repositories pinned to it keep their pin, emptied: their work for that role is refused (`pinned_app_removed`) until an owner pins another connection, or the same App is added again. The connection people link their accounts with is refused while another author connection exists (409 `in_use_for_user_link`; choose another with `PUT …/github-settings/user-link-app` first); the last author connection is removed with the link. Without a reviewer App, review work is refused from the next request on (409 `GITHUB_REFUSED` `no_reviewer_app`). `GET` on it answers `usage` first. The App stays on GitHub. 404 when none is registered. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteGitHubAppResponseSchema,
      description: "Deleted; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    idempotent: false,
  },
  listWorkspaceGitHubApps: {
    method: "get",
    path: "/v1/workspaces/{id}/github-apps",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Every GitHub App connection of the workspace (owner)",
    description:
      "Each registered App connection, author ones first and oldest first within a role, with its `connection_id`, as stored: nothing is asked of GitHub. A role may have several connections; `…/github-apps/{connection_id}` reads, rotates the key of, or removes one. API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: listGitHubAppsResponseSchema,
      description: "The connections; never a private key.",
      example: { github_apps: [] },
    },
    errors: [401, 403, 404, 503],
  },
  addWorkspaceGitHubApp: {
    method: "post",
    path: "/v1/workspaces/{id}/github-apps",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Add a GitHub App connection for a role (owner)",
    description:
      "Takes `role`, the App's id and private key, checks the key with GitHub as `PUT …/github-apps/{role}` does and stores a new connection; a role may have any number. An App already registered in the workspace, in either role, is 409 `GITHUB_APP_CONFLICT` `same_app`; a reviewer App needs an author App first (409 `no_author_app`). The first author connection is the one people link their accounts with. Pins that the same App held before it was removed are filled again with the new connection (`pins_restored`). Writes a `set_github_app` receipt. API keys are refused.",
    auth: "session",
    body: postGitHubAppRequestSchema,
    requestExample: {
      role: "author",
      app_id: 234569,
      private_key: "[REDACTED]",
    },
    success: {
      status: 200,
      schema: putGitHubAppResponseSchema,
      description: "Stored; the new connection and the receipt.",
      example: {
        github_app: {
          role: "author",
          connection_id: "019a0000-0000-7000-8000-0000000000c9",
          app_id: 234569,
          slug: "acme-second",
          name: "Acme second",
          html_url: "https://github.com/apps/acme-second",
          private_key: {
            updated_at: "2026-11-02T09:00:00Z",
            updated_by: { user_id: EXAMPLE_USER_ID, display_name: "Jae" },
          },
          created_at: "2026-11-02T09:00:00Z",
          updated_at: "2026-11-02T09:00:00Z",
          permissions: {
            contents: "write",
            metadata: "read",
            pull_requests: "write",
          },
          permissions_checked_at: "2026-11-02T09:00:00Z",
          warnings: [],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        pins_cleared: 0,
        pins_restored: 0,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["GITHUB_APP_CONFLICT"] },
    errorNotes: {
      BACKEND_UNAVAILABLE:
        "Also when GitHub could not be reached (`github_unreachable`); nothing stored changed.",
    },
    idempotent: false,
  },
});
