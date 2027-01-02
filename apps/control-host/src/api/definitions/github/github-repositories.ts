import {
  agentIdParamsSchema,
  getGitHubRepositoryAppPinsResponseSchema,
  githubRepositoryAppPinParamsSchema,
  githubRepositoryPageQuerySchema,
  githubRepositoryParamsSchema,
  githubRepositoryWriteResponseSchema,
  listAgentGitHubRepositoriesResponseSchema,
  listGitHubRepositoriesResponseSchema,
  patchGitHubRepositoryRequestSchema,
  pickAgentGitHubRepositoryRequestSchema,
  pickAgentGitHubRepositoryResponseSchema,
  putGitHubRepositoryAppPinRequestSchema,
  putGitHubRepositoryAppPinResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { EXAMPLE_AGENT_ID, EXAMPLE_RECEIPT_ID } from "../shared.ts";

const EXAMPLE_GITHUB_INSTALLATION_SUMMARY = {
  id: 4242,
  account: "acme",
  connection_id: "019a0000-0000-7000-8000-0000000000b1",
  role: "author",
  permissions: { contents: "write", pull_requests: "write", metadata: "read" },
  repository_count: 1,
};

const INSTALLATION_ID_PARAMETER =
  "The GitHub App installation to list. Required while the role has several connections.";

const PER_PAGE_PARAMETER = "How many repositories GitHub puts on a page.";

const GITHUB_REPOSITORIES_REPOSITORY_ID_PARAMETER =
  "The repository's id in the workspace's repository catalog.";

export const githubRepositoriesApi = defineApi({
  listGitHubRepositories: {
    method: "get",
    path: "/v1/workspaces/{id}/github-repositories",
    params: workspaceParamsSchema,
    parameters: {
      installation_id: INSTALLATION_ID_PARAMETER,
      per_page: PER_PAGE_PARAMETER,
    },
    tag: "Workspace settings",
    summary:
      "A page of the GitHub Apps' repositories, and the catalog's (owner)",
    description:
      "The repositories one installation of the workspace's GitHub Apps reaches, a page at a time as GitHub pages them (`GET /installation/repositories`): `installation_id` picks the installation (absent: the first not suspended, the author App's before the reviewer App's, by account; while the role read first has several connections, absent is 400 `installation_required`), `page` and `per_page` (at most 100) the page, and `total_count` is GitHub's count. `installations` lists the author App's installations, then the reviewer App's, each with its App's `connection_id` and `role`, the `permissions` the account approved, and `repository_count` (GitHub's count, asked for the first 20 installations; null past them or when GitHub did not give it). An App GitHub does not answer for leaves its installations out. Nothing is registered: a repository becomes a catalog row when an agent's manager picks it (`POST /v1/agents/{id}/github/repositories`), and `catalog_id` then names it; `agent_count` counts agents with GitHub on whose settings now name it, and on a reviewer App's page only those that turn review on. `unavailable` says why the page is empty: `no_author_app`, `no_installation`, or, with no `installation_id` named, GitHub not answering (`github_unavailable` or `github_app_auth_failed`, the author App's cause first) or every installation suspended (`installation_suspended`); then `catalog` and the installations that were read still come back, to name one. `catalog` lists the rows picks resolved or a seed left (`source` `selection`, `console` or `seed`; their branch is changed with PATCH), each with its `agent_count`; `installed` says whether an installation of any author App covers a row now (asked for the first 100 rows; null past them, or when GitHub could not answer for an App and none said yes), and a row's `pins` names the connection each role's work uses (`GET …/app-pins` for the choices). An installation id no registered App has, or one GitHub no longer has, is 404 `installation_not_found`; a suspended one is 409 `INSTALLATION_SUSPENDED`; GitHub not answering for the App that may hold a named installation is 502 `GITHUB_UNAVAILABLE` (`github_unavailable` is worth retrying, `github_app_auth_failed` is not). API keys are refused.",
    auth: "session",
    query: named("GitHubRepositoryPageQuery", githubRepositoryPageQuerySchema),
    success: {
      status: 200,
      schema: listGitHubRepositoriesResponseSchema,
      description: "The page and the catalog's repositories.",
      example: {
        installations: [EXAMPLE_GITHUB_INSTALLATION_SUMMARY],
        installation_id: 4242,
        page: 1,
        per_page: 30,
        total_count: 1,
        repositories: [
          {
            github_repository_id: 123456789,
            full_name: "acme/app",
            default_branch: "main",
            private: true,
            catalog_id: "app",
            agent_count: 1,
          },
        ],
        unavailable: null,
        catalog: [
          {
            id: "app",
            github_repository_id: 123456789,
            full_name: "acme/app",
            url: "https://github.com/acme/app.git",
            branch: "main",
            source: "selection",
            version: 1,
            installed: true,
            updated_at: "2026-11-01T09:00:00Z",
            agent_count: 1,
            agents: [{ id: EXAMPLE_AGENT_ID, name: "Release helper" }],
            last_used_at: "2026-12-20T04:12:00Z",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 409, 502],
    errorCodes: {
      409: ["INSTALLATION_SUSPENDED"],
      502: ["GITHUB_UNAVAILABLE"],
    },
  },
  updateGitHubRepository: {
    method: "patch",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}",
    params: githubRepositoryParamsSchema,
    parameters: { repositoryId: GITHUB_REPOSITORIES_REPOSITORY_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Change a repository's default branch (owner)",
    description:
      "Sets the branch sessions start from. `version` is the one last read; another is 409 `REVISION_CONFLICT`. GitHub is asked for the branch first: one the repository does not have is 400 `branch_not_found`, a repository no installation of an author App covers is 400 `not_installed`, and GitHub not answering is 502 `GITHUB_UNAVAILABLE`; nothing is stored then. A session already running on the repository is refused its next repository request (`CATALOG_MISMATCH`). Writes a `set_repository_branch` receipt with the branch before and after. API keys are refused.",
    auth: "session",
    body: patchGitHubRepositoryRequestSchema,
    requestExample: { branch: "develop", version: 1 },
    success: {
      status: 200,
      schema: named(
        "GitHubRepositoryWriteResponse",
        githubRepositoryWriteResponseSchema,
      ),
      description: "Changed; the repository and the receipt.",
      example: {
        repository: {
          id: "app",
          github_repository_id: 123456789,
          full_name: "acme/app",
          url: "https://github.com/acme/app.git",
          branch: "develop",
          source: "selection",
          version: 2,
          installed: true,
          updated_at: "2026-11-01T09:05:00Z",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 502],
    errorCodes: { 409: ["REVISION_CONFLICT"], 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  getGitHubRepositoryAppPins: {
    method: "get",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins",
    params: githubRepositoryParamsSchema,
    parameters: { repositoryId: GITHUB_REPOSITORIES_REPOSITORY_ID_PARAMETER },
    tag: "Workspace settings",
    summary:
      "Which App connection a repository uses per role, and the choices (owner)",
    description:
      "`pins` names the connection each role's work on the repository uses (null: none yet, or the pinned one was removed, which the gate then refuses as `pinned_app_removed`). `candidates` lists every connection with `installed`: whether an installation of its App covers the repository now (null when GitHub did not answer). API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: getGitHubRepositoryAppPinsResponseSchema,
      description: "The pins and the candidates.",
      example: {
        catalog_id: "app",
        pins: {
          author: "019a0000-0000-7000-8000-0000000000c9",
          reviewer: null,
        },
        candidates: [
          {
            connection_id: "019a0000-0000-7000-8000-0000000000c9",
            role: "author",
            name: "Acme second",
            app_id: 234569,
            installed: true,
          },
        ],
      },
    },
    errors: [401, 403, 404],
  },
  putGitHubRepositoryAppPin: {
    method: "put",
    path: "/v1/workspaces/{id}/github-repositories/{repositoryId}/app-pins/{role}",
    params: githubRepositoryAppPinParamsSchema,
    parameters: {
      repositoryId: GITHUB_REPOSITORIES_REPOSITORY_ID_PARAMETER,
      role: "The GitHub App role the pin is for.",
    },
    tag: "Workspace settings",
    summary:
      "Pin the App connection a repository's work uses for a role (owner)",
    description:
      "Sets the connection `role`'s tokens for the repository are issued from. The connection must be the workspace's and of that role (else 404, or 400 `role_mismatch`), and an installation of its App must cover the repository now (400 `not_installed`); GitHub not answering is 502 `GITHUB_UNAVAILABLE`. Tokens already issued keep working until they expire; the next one comes from the new connection. Writes a `set_repository_github_app` receipt with the connection before and after; `receipt_id` is null when it was already pinned there. API keys are refused.",
    auth: "session",
    body: putGitHubRepositoryAppPinRequestSchema,
    requestExample: { connection_id: "019a0000-0000-7000-8000-0000000000c9" },
    success: {
      status: 200,
      schema: putGitHubRepositoryAppPinResponseSchema,
      description: "Pinned; the receipt.",
      example: {
        catalog_id: "app",
        role: "author",
        connection_id: "019a0000-0000-7000-8000-0000000000c9",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 413, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
  listAgentGitHubRepositories: {
    method: "get",
    path: "/v1/agents/{id}/github/repositories",
    params: agentIdParamsSchema,
    parameters: {
      installation_id: INSTALLATION_ID_PARAMETER,
      per_page: PER_PAGE_PARAMETER,
    },
    tag: "Agents",
    summary: "A page of the author App's repositories, to pick for the agent",
    description:
      "The repositories one installation of the author App reaches, a page at a time, as `GET /v1/workspaces/{id}/github-repositories` pages them (its failures too), with `catalog_id` set on those a pick resolved already; `installations` lists only the author Apps'. With several author connections, `installation_id` is required (400 `installation_required`). Only when the workspace's `repository_ceiling` runs on every App repository (`github_app_repositories: installed`); otherwise `unavailable` is `ceiling_listed` (pick among `options.repositories` of `GET /v1/agents/{id}/github`), and the page is empty. Whoever manages the agent reads it.",
    auth: "session",
    query: named("GitHubRepositoryPageQuery", githubRepositoryPageQuerySchema),
    success: {
      status: 200,
      schema: listAgentGitHubRepositoriesResponseSchema,
      description: "The page.",
      example: {
        installations: [EXAMPLE_GITHUB_INSTALLATION_SUMMARY],
        installation_id: 4242,
        page: 1,
        per_page: 30,
        total_count: 1,
        repositories: [
          {
            github_repository_id: 123456789,
            full_name: "acme/app",
            default_branch: "main",
            private: true,
            catalog_id: null,
          },
        ],
        unavailable: null,
      },
    },
    errors: [400, 401, 403, 404, 409, 502],
    errorCodes: {
      409: ["INSTALLATION_SUSPENDED"],
      502: ["GITHUB_UNAVAILABLE"],
    },
  },
  pickAgentGitHubRepository: {
    method: "post",
    path: "/v1/agents/{id}/github/repositories",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Resolve an App repository to the catalog id the settings name",
    description:
      "Takes a repository from `GET …/github/repositories` and returns the catalog id to put in `settings.repositories` of the next `PUT /v1/agents/{id}/github/settings`; nothing about the agent's settings changes. The server reads the repository by its GitHub id and checks that the named installation covers it, then takes its URL and default branch from GitHub. The same repository always resolves to the same id, by its GitHub id: the first pick writes a `resolve_repository` receipt (`receipt_id`), and so does a pick after a rename on GitHub, which moves the row to the new name and URL; other picks return null. A repository with no author pin yet is pinned to the connection whose App holds the installation (a `set_repository_github_app` receipt), and `connection_id` names the author connection it is pinned to; a pin made before stays. 400 `details.reason_code`: `repository_not_allowed` (the workspace's ceiling does not run on App repositories), `no_author_app`, `not_installed` (the author App has no such installation, or it does not cover the repository), `name_held` (another row has that name: another GitHub repository's, or one not yet tied to a GitHub id), or `invalid_ref` (`replaces` names no catalog repository). The page says which row it is in `name_held_by`; named in `replaces`, the picked repository takes its name: the other row takes the name GitHub has for its own repository now, and is removed when GitHub answers that the installation sees none. Two rows whose repositories swapped names take each other's, and a third row in the way is followed the same way but never removed. GitHub not answering is 502 `GITHUB_UNAVAILABLE`, and an installation GitHub dropped while it was read is 404 `installation_not_found`; nothing stored changed. A signed-in manager of the agent; API keys are refused.",
    auth: "session",
    body: pickAgentGitHubRepositoryRequestSchema,
    requestExample: { installation_id: 4242, github_repository_id: 123456789 },
    success: {
      status: 200,
      schema: pickAgentGitHubRepositoryResponseSchema,
      description:
        "The catalog id, and the receipt when this pick added or renamed its row.",
      example: { catalog_id: "app", receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 502, 503],
    errorCodes: { 502: ["GITHUB_UNAVAILABLE"] },
    idempotent: false,
  },
});
