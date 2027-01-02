import {
  listRepositoryEnvironmentsResponseSchema,
  repositoryEnvironmentLogSchema,
  repositoryEnvironmentParamsSchema,
  repositoryEnvironmentQuerySchema,
  repositoryEnvironmentSchema,
  startEnvironmentSessionRequestSchema,
  startEnvironmentSessionResponseSchema,
} from "@werft-ai/contracts/environments";
import { defineApi } from "../define.ts";

const AGENT = "019a0000-0000-7000-8000-0000000000c1";

const COMMON = { tag: "Workspace settings", auth: "session" } as const;
const PLACE = {
  parameters: {
    repository_id: "The repository's catalog ID.",
    agent_id:
      "Reads as from this agent's repositories. Left out, as from the workspace's, which takes an owner.",
  },
  params: repositoryEnvironmentParamsSchema,
  query: repositoryEnvironmentQuerySchema,
} as const;
const PATH = "/v1/repository-environments/{repository_id}";

export const repositoryEnvironmentsApi = defineApi({
  listRepositoryEnvironments: {
    ...COMMON,
    method: "get",
    path: "/v1/repository-environments",
    parameters: { agent_id: PLACE.parameters.agent_id },
    summary: "How the repositories' environments stand",
    description:
      "One row for each repository the agent's GitHub settings name, for whoever may read those settings; without `agent_id`, for each one any agent uses, for owners. `state`: `none` (nothing prepared), `finding` (a session looks for the setup commands), `proposal` (its pull request waits to be merged), `running`, `ready`, `failed`, `secret` (the commands name a secret of the workspace, so each session runs them) and `outside` (they downloaded files that cannot be verified, so each session runs them). API keys are refused.",
    query: repositoryEnvironmentQuerySchema,
    success: {
      status: 200,
      schema: listRepositoryEnvironmentsResponseSchema,
      description: "One row for each repository.",
      example: { items: [{ repository_id: "example-app", state: "ready" }] },
    },
    errors: [400, 401, 403, 404, 503],
  },
  getRepositoryEnvironment: {
    ...COMMON,
    ...PLACE,
    method: "get",
    path: PATH,
    summary: "One repository's environment",
    description:
      "The setup commands of `.werft/config.yaml` on the registered branch that are prepared ahead (those with no `when`), the tool versions, the last preparation and what the next session starts from. `starts_from` is null where the next session installs from scratch. A preparation that stopped to make room for a session is not in `latest`. `hosts` are the hosts of the files it could not verify, and `unverified_files` those files: their addresses without the scheme and the query. `blocked` are the packages that were blocked, and `blocked_files` the other files, because they are not what they are known to be (`differs`) or are no longer to be used (`withdrawn`). `session` and `pull_request` are of the session that looks for the commands, and null where the caller may not see it. `agents` are those the caller may use that use the repository; one with `shell_blocked` cannot be asked for the setup. `can_prepare` is false while no agent that uses the repository may take public packages: nothing is prepared then. `can_manage` says whether the caller may prepare it again and read its log; `log_end` is null for the others. 404 for a repository that is not in the list. API keys are refused.",
    success: {
      status: 200,
      schema: repositoryEnvironmentSchema,
      description: "The environment.",
      example: {
        repository_id: "example-app",
        name: "example/app",
        branch: "main",
        state: "ready",
        commands: ["bun install --frozen-lockfile"],
        tools: [{ tool: "bun", version: "1.4.4", file: ".bun-version" }],
        starts_from: { made_at: "2027-01-02T00:10:41.000Z" },
        latest: {
          commit_sha: "3f2a9c1d4b5e6f708192a3b4c5d6e7f8091a2b3c",
          started_at: "2027-01-02T00:10:00.000Z",
          finished_at: "2027-01-02T00:10:41.000Z",
          stopped_at: null,
          hosts: [],
          unverified_files: [],
          blocked: [],
          blocked_files: [],
          again_at: "2027-01-09T00:10:00.000Z",
          log_end: null,
        },
        session: null,
        pull_request: null,
        agents: [{ id: AGENT, name: "Backend" }],
        can_prepare: true,
        can_manage: true,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  getRepositoryEnvironmentLog: {
    ...COMMON,
    ...PLACE,
    method: "get",
    path: `${PATH}/log`,
    summary: "The log of a repository's last preparation",
    description:
      "What the setup commands printed, its last 64 KiB. For the agent's managers and owners; without `agent_id`, for owners. 404 before the first preparation.",
    success: {
      status: 200,
      schema: repositoryEnvironmentLogSchema,
      description: "The log.",
      example: {
        log: "$ bun install --frozen-lockfile\n1284 packages installed",
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  prepareRepositoryEnvironment: {
    ...COMMON,
    ...PLACE,
    method: "post",
    path: `${PATH}/preparations`,
    idempotent: false,
    summary: "Prepare a repository's environment again",
    description:
      "For the agent's managers and owners; without `agent_id`, for owners. It begins once no session waits for the room, and until it is done sessions start from what was prepared before. A repository with no setup commands, or whose commands name a secret, is not prepared.",
    success: { status: 204, description: "Asked for." },
    errors: [400, 401, 403, 404, 503],
  },
  startEnvironmentSession: {
    ...COMMON,
    ...PLACE,
    method: "post",
    path: `${PATH}/sessions`,
    summary: "Have an agent propose a repository's setup commands",
    description:
      "Starts a session of the caller's with `agent_id`, one of the `agents` that `GET /v1/repository-environments/{repository_id}` names, that runs the commands and opens a pull request with them; where the last preparation failed, one that fixes them. Nothing changes until a person merges it. An agent whose settings block the shell is refused with 409 and `reason_code` `shell_blocked`. Where a session is at it already, or its pull request is open, nothing starts: `started` is false, and `session_id` names that one if the caller may see it.",
    body: startEnvironmentSessionRequestSchema,
    requestExample: { agent_id: AGENT, locale: "en" },
    success: {
      status: 200,
      schema: startEnvironmentSessionResponseSchema,
      description: "The session that looks for them.",
      example: {
        started: true,
        session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 422, 503],
    errorCodes: {
      400: ["BAD_REQUEST"],
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "IDEMPOTENCY_CONFLICT",
        "AGENT_SETTINGS_UNAVAILABLE",
        "AGENT_NOT_RUNNABLE",
      ],
      413: ["PAYLOAD_TOO_LARGE", "STORAGE_LIMIT_EXCEEDED"],
    },
  },
});
