import {
  agentGitHubActivityResponseSchema,
  agentGitHubResponseSchema,
  agentIdParamsSchema,
  putAgentGitHubEnabledRequestSchema,
  putAgentGitHubEnabledResponseSchema,
  putAgentGitHubRepositoryAccessRequestSchema,
  putAgentGitHubRepositoryAccessResponseSchema,
  putAgentGitHubSettingsRequestSchema,
  putAgentGitHubSettingsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const agentGithubApi = defineApi({
  getAgentGitHub: {
    method: "get",
    path: "/v1/agents/{id}/github",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's GitHub switch, settings and what may be turned on",
    description:
      "`enabled` is the switch that applies at once (`PUT …/github/enabled`). `github` is the agent's own GitHub settings, or the active settings' pin while the agent has none; null when neither exists, when `legacy_defaults` is what a first save starts from (no repository, nothing optional). `settings_revision` is the row's revision (null without a row). `push_attached` (`allow` or `deny`) is the push policy for every repository, as a new session would read it: `allow` for a row saved before the field existed or while there is no row, and `deny` where the retired push approval switch or `ask` was saved (on the row or the active settings' pin). `push_block_reason` says why it is `deny`: `approval_retired` (it was set to ask a person before each push, which no longer exists) or `set_to_deny` (someone who managed the agent chose it); null while it is `allow`, and where the records do not tell. No person approves a push. GitHub settings are saved with `PUT …/github/settings`, never as part of a settings version. `options.repositories` lists the catalog's GitHub repositories with why one cannot be picked (`repository_not_allowed` by the workspace's repository ceiling; `repository_ceiling_unset` is true while the workspace has none yet, and the list is then judged against the default the first save writes, without writing it on this read), and `installed`: whether the author and the reviewer App are installed on each, as GitHub answers now (null when there is no such App or no answer). `options.features` says, per optional permission, why it cannot be turned on: `github_host_unsupported` (every chosen repository is on a GitHub Enterprise host), `over_workspace_ceiling`, `no_reviewer_app`, or `app_permission_missing` (the App's permissions as last read lack it; the token request decides). Whoever manages the agent reads it, and so do the active people in its managing team and additional teams.",
    auth: "session",
    success: {
      status: 200,
      schema: agentGitHubResponseSchema,
      description: "The switch, the pinned settings and the options.",
      example: {
        enabled: true,
        active_settings_id: "rel_example",
        settings_revision: 3,
        push_attached: "allow",
        push_block_reason: null,
        github: {
          repositories: ["werft-sandbox"],
          features: {
            workflows: false,
            actions: true,
            checks: false,
            review: false,
          },
          actions_allow: [{ workflow: "ci.yml", ref: "release/*" }],
        },
        legacy_defaults: null,
        options: {
          repository_ceiling_unset: false,
          repositories: [
            {
              id: "werft-sandbox",
              url: "https://github.com/example/werft-sandbox",
              available: true,
              reason: null,
              installed: { author: true, reviewer: null },
            },
          ],
          features: {
            workflows: { available: false, reason: "app_permission_missing" },
            actions: { available: true, reason: null },
            checks: { available: false, reason: "over_workspace_ceiling" },
            review: { available: false, reason: "no_reviewer_app" },
            merge: { available: true, reason: null },
          },
        },
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentGitHubSettings: {
    method: "put",
    path: "/v1/agents/{id}/github/settings",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Save the agent's GitHub settings",
    description:
      "Replaces the agent's whole settings row in one transaction and makes no new settings version: a new session reads it at once, a session already running on the agent's settings takes a change that widens from its next turn, and a change that narrows reaches running sessions at once. `expected_revision` is `settings_revision` as read (null when there was no row); another value answers 409 `REVISION_CONFLICT`. `push_attached` (`allow` or `deny`) is optional: left out, a first save takes the active settings' policy (`allow` without active settings or GitHub settings in them, `deny` where its pin had the retired push approval switch on or cannot be read) and a later save keeps the policy the row applies now (`deny` where the retired push approval switch or `ask` was saved). `push_approval` and `push_attached: ask` are refused (400): no person approves a push. `updated_by` is always the caller, so the first save of an agent also fixes the rollback floor at the snapshot-reading image. Only repositories the save adds are checked against the catalog and the workspace's repository ceiling, and features it turns on against the feature ceiling (400 with `reason_code`). `settings.features.merge` (optional; left out it is off) lets the agent merge pull requests, whoever opened them, under the ceiling's `merge`; a settings version's pin never carries it. Writes a `set_agent_github` receipt with `result.change = \"settings\"` and the values before and after; `receipt_id` is null when a person's row already held them. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: putAgentGitHubSettingsRequestSchema,
    requestExample: {
      expected_revision: 3,
      settings: {
        repositories: ["werft-sandbox"],
        features: {
          workflows: false,
          actions: true,
          checks: false,
          review: false,
        },
        actions_allow: [{ workflow: "ci.yml" }],
      },
      push_attached: "allow",
    },
    success: {
      status: 200,
      schema: putAgentGitHubSettingsResponseSchema,
      description: "Saved.",
      example: { settings_revision: 4, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  putAgentGitHubRepositoryAccess: {
    method: "put",
    path: "/v1/agents/{id}/github/repository-access",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn one GitHub repository on or off for the agent",
    description:
      "One toggle, one change, no new settings version: a new session reads it at once, and turning a repository off reaches running sessions too. `repository` is a `ref` from `GET …/github` (`selected_repositories`, `options.repositories`) to turn a repository the catalog holds on or off, or `installation_id` with `github_repository_id` from `GET …/github/repositories` to turn on one the catalog may not hold yet; a repository is turned off by its `ref` only. The catalog row (added, or moved to a new name after a rename on GitHub), the settings, the receipts and the author App pin are written in one transaction, so a refusal or a failure anywhere leaves none of them. The change is applied to the row as it stands, so toggles of other repositories are kept and the last one of a repository stays. `expected_revision` is optional: left out, nothing is compared; given (null when there was no row) and different, the answer is 409 `REVISION_CONFLICT` with `details.revision`, and the caller reads `GET …/github` again. An agent with no settings row starts from its active settings' GitHub pins, read under the agent's lock; with no active settings, or pins this image cannot read, that is 409 `REVISION_CONFLICT` with `reason_code: settings_seed_unavailable`. 400 `reason_code`: `invalid_ref`, `repository_not_found`, `repository_not_allowed` (the workspace's repository ceiling; a repository picked from an installation also needs a ceiling that runs on the App's repositories), `app_required`, `name_held` (another row has that name; with its `name_held_by` in `replaces`, the picked repository takes that row's place in the agent's settings and in the catalog, as in `POST …/github/repositories`),`no_author_app` or `not_installed` (as `POST …/github/repositories`). Writes a `set_agent_github` receipt with `result.change = \"repository\"` when the settings changed; `receipt_id` is null when the repository already was in that state. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: putAgentGitHubRepositoryAccessRequestSchema,
    requestExample: {
      repository: { ref: "r1.d2Vyc3QtYXBw" },
      enabled: true,
    },
    success: {
      status: 200,
      schema: putAgentGitHubRepositoryAccessResponseSchema,
      description: "The repository is in the requested state.",
      example: {
        settings_revision: 4,
        receipt_id: EXAMPLE_RECEIPT_ID,
        enabled: true,
        repository: {
          ref: "r1.d2Vyc3QtYXBw",
          repository: "octo/werft-app",
          private: null,
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 502, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"], 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  putAgentGitHubEnabled: {
    method: "put",
    path: "/v1/agents/{id}/github/enabled",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Turn the agent's GitHub use on or off",
    description:
      "Applies at once, without a new settings version: off refuses every GitHub token for the agent's sessions from the next request on, running ones included (403 `GITHUB_REFUSED` `github_disabled`). Writes a `set_agent_github` receipt when the value changes; `receipt_id` is null when it already held. Agent managers with a web session only; API keys are refused.",
    auth: "session",
    body: putAgentGitHubEnabledRequestSchema,
    requestExample: { enabled: false },
    success: {
      status: 200,
      schema: putAgentGitHubEnabledResponseSchema,
      description: "Saved.",
      example: { enabled: false, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  getAgentGitHubActivity: {
    method: "get",
    path: "/v1/agents/{id}/github/activity",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's latest GitHub receipts",
    description:
      "Up to 20 receipts, newest first: `set_agent_github`, `set_agent_mcp` (a save of the agent's MCP settings, with the names before and after and no values), the `save_agent_settings` and `activate_agent` receipts that changed the GitHub settings (`result.github_changed`; an earlier release wrote a save as `create_agent_release`), and for the agent's sessions a refused `mint_github_token` (`failed`, with `result.reason_code`; a token handed out is left out, since every clone and push writes one), `dispatch_workflow`, `rerun_workflow` and `review_pull_request`. Found by target, not by actor, so settings a person saved are listed. Session receipts come only from sessions the caller can see, filtered before the 20 are cut: an agent manager is not shown a private session nobody shared with them. Whoever manages the agent reads it, and so do the active people in its managing team and additional teams.",
    auth: "session",
    success: {
      status: 200,
      schema: agentGitHubActivityResponseSchema,
      description: "The receipts.",
      example: { items: [] },
    },
    errors: [401, 403, 404, 503],
  },
});
