import {
  allowPackageRequestSchema,
  listPackageAlertsResponseSchema,
  listPackageBlocksQuerySchema,
  listPackageBlocksResponseSchema,
  listPackageInstallsQuerySchema,
  listPackageInstallsResponseSchema,
  listRepositoryUpdatesQuerySchema,
  listRepositoryUpdatesResponseSchema,
  packageAllowanceSchema,
  packageBlockQuerySchema,
  packageBlockResponseSchema,
  packageInstallQuerySchema,
  packageInstallResponseSchema,
  repositoryUpdateQuerySchema,
  repositoryUpdateResponseSchema,
  startRepositoryUpdateRequestSchema,
  startRepositoryUpdateResponseSchema,
} from "@werft-ai/contracts/package-security";
import type { RouteDeclaration } from "./openapi.ts";

export const PACKAGE_SECURITY_REQUEST_COMPONENTS = {
  ListPackageBlocksQuery: listPackageBlocksQuerySchema,
  PackageBlockQuery: packageBlockQuerySchema,
  ListPackageInstallsQuery: listPackageInstallsQuerySchema,
  PackageInstallQuery: packageInstallQuerySchema,
  AllowPackageRequest: allowPackageRequestSchema,
  ListRepositoryUpdatesQuery: listRepositoryUpdatesQuerySchema,
  RepositoryUpdateQuery: repositoryUpdateQuerySchema,
  StartRepositoryUpdateRequest: startRepositoryUpdateRequestSchema,
};

export const PACKAGE_SECURITY_RESPONSE_COMPONENTS = {
  ListPackageBlocksResponse: listPackageBlocksResponseSchema,
  PackageBlockResponse: packageBlockResponseSchema,
  ListPackageInstallsResponse: listPackageInstallsResponseSchema,
  PackageInstallResponse: packageInstallResponseSchema,
  PackageAllowance: packageAllowanceSchema,
  ListRepositoryUpdatesResponse: listRepositoryUpdatesResponseSchema,
  RepositoryUpdateResponse: repositoryUpdateResponseSchema,
  StartRepositoryUpdateResponse: startRepositoryUpdateResponseSchema,
  ListPackageAlertsResponse: listPackageAlertsResponseSchema,
};

const BLOCK = {
  registry: "npm",
  name: "example-lib",
  version: "1.0.7",
  reason: "known_malware",
  advisory_id: "MAL-2026-000000",
  available_at: null,
  blocked_at: "2026-12-24T03:02:00.000Z",
  allowance: null,
} as const;
const INSTALL = {
  registry: "npm",
  name: "example-lib",
  version: "1.0.6",
  installed_at: "2026-12-24T03:02:00.000Z",
  session_count: 1,
  advisory_id: null,
} as const;
const SESSIONS = {
  sessions: [
    {
      session_id: "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01",
      title: "Check the dependencies",
      agent_id: "019a0000-0000-7000-8000-0000000000c1",
      at: "2026-12-24T03:02:00.000Z",
    },
  ],
  hidden_session_count: 1,
} as const;

const UPDATE_AGENT = "019a0000-0000-7000-8000-0000000000c1";
const UPDATE = {
  repository_id: "example-app",
  name: "example/app",
  state: "needed",
  last_checked_at: null,
  lockfiles_unread: false,
  packages: [
    {
      registry: "npm",
      name: "example-lib",
      version: "2.3.0",
      severity: "critical",
      fixed: "2.3.2",
      advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example advisory" }],
      pull_request: null,
    },
  ],
  session: null,
  pull_request: null,
  automatic: null,
} as const;

const WHOSE =
  "`sessions` lists the latest hundred of those the caller may read, `session_count` counts them all, and `hidden_session_count` is how many more there are that the caller may not read: nothing else is told of those. A deleted or hidden session is in none of them.";
const COMMON = { tag: "Owner", auth: "session" } as const;
const READ_ERRORS = [400, 401, 403, 503];

export const PACKAGE_SECURITY_ROUTE_DECLARATIONS = [
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/updates",
    operationId: "listRepositoryUpdates",
    summary: "The repositories whose packages have security updates",
    description:
      "Owners. One row for each repository whose lockfiles Werft reads and that a session the caller may read took packages in, and for each one whose Dependabot alerts Werft reads and that an agent or such a session uses. `packages` are the versions with a critical or high vulnerability that such a session took and the default branch's lockfiles still hold, together with those a Dependabot alert names, each once, with the version that fixes it, the critical ones first. A package leaves the list once the lockfiles no longer hold it and its alert is closed. Its `version` is the range a manifest asks for where Dependabot names no exact version, and its `pull_request` is the one Dependabot has open for it: no session is asked to update that package too. What only other sessions took is not in the list. `state` says how the updates stand, and the list has them in this order: `failed` (the session that was to update them failed), `needed`, `checks_failing` (its pull request is open and a check failed), `in_progress`, `in_review` (its pull request is open, or Dependabot has one open for every package), `unknown` (`packages` is empty, but a lockfile was not read whole or not checked yet, or the alerts could not be read, so there may be updates), `none`. `last_checked_at` is set where the alerts could not be read the last time and were read before: what `packages` has of them is from then, and `automatic` starts nothing from it. `lockfiles_unread` is true where a lockfile could not be read, whatever the `state`: the repository may have more than `packages`. `session` and the row's own `pull_request` are of a session the caller may read; `in_progress` with a null `session` is one the caller may not read, while it works. `automatic` is the routine that updates the repository on its own: it is told what sessions everyone in its channel may open took, and `left_out` is how many of `packages` it is not told of. `leaves_out_dependabot` is true until an owner saves the routine with `includes_dependabot_alerts`. `pending_count` counts every repository that has updates, whatever the filter, and `hidden_session_count` the sessions the caller may not read that took a version some repository has to update, whichever. `dependabot` says how reading the alerts went: `not_permitted_count` repositories have a GitHub App without read access to Dependabot alerts, or one an account has not approved it for, GitHub gave no answer for `failed_count` others, and the alerts of `unread_count` were not read yet. The first page asks for alerts older than ten minutes to be read again, and `reading` is true until they are. Werft only reads alerts and never closes or changes one.",
    query: "ListRepositoryUpdatesQuery",
    success: {
      status: 200,
      schema: "ListRepositoryUpdatesResponse",
      description: "One page, by state, then the most critical first.",
      example: {
        items: [UPDATE],
        next_cursor: null,
        pending_count: 1,
        hidden_session_count: 1,
        dependabot: {
          not_permitted_count: 0,
          failed_count: 0,
          unread_count: 0,
          reading: false,
        },
      },
    },
    errors: READ_ERRORS,
  },
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/update",
    operationId: "getRepositoryUpdate",
    summary: "One repository's security updates and who can make them",
    description:
      "Owners. The row `GET /v1/workspace/package-security/updates` lists; 404 for one it would not list. `agents` are those the caller may use whose settings name the repository, the one that last worked in it first.",
    query: "RepositoryUpdateQuery",
    success: {
      status: 200,
      schema: "RepositoryUpdateResponse",
      description: "The repository, and the agents that can update it.",
      example: {
        ...UPDATE,
        agents: [{ id: UPDATE_AGENT, name: "Backend" }],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    ...COMMON,
    method: "post",
    path: "/v1/workspace/package-security/update-sessions",
    operationId: "startRepositoryUpdate",
    summary: "Have an agent update a repository's vulnerable packages",
    description:
      "Owners, signed in. Starts a session of the caller's with `agent_id` that updates every package `GET /v1/workspace/package-security/update` lists, but for those Dependabot has a pull request open for, and opens one pull request; a person merges it. Where a session the caller may read is at it already, or its pull request is open, nothing starts: `started` is false and the answer names that one. Where one the caller may not read works at it now, or another owner is just starting one, nothing starts either and `session_id` is null. The same goes for a repository where Dependabot has a pull request open for every package. 404 for a repository with nothing to update, and for an agent that is not among its `agents`.",
    body: "StartRepositoryUpdateRequest",
    requestExample: {
      repository_id: "1101245001",
      agent_id: SESSIONS.sessions[0].agent_id,
      locale: "en",
    },
    success: {
      status: 200,
      schema: "StartRepositoryUpdateResponse",
      description: "The session that updates them.",
      example: {
        started: true,
        session_id: SESSIONS.sessions[0].session_id,
        pull_request: null,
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
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/alerts",
    operationId: "listPackageAlerts",
    summary: "Packages taken that are now known to be malicious",
    description: `Owners. Every version a session of the workspace took that was found to be malicious afterwards, the latest found first, until an owner resolves it. Whoever's session took it, its name, version and times are told: \`created_at\` is when it was found to be. ${WHOSE} It changes nothing.`,
    success: {
      status: 200,
      schema: "ListPackageAlertsResponse",
      description: "Those nobody resolved.",
      example: {
        items: [
          {
            id: "5b1e7c3a-9d24-4f60-8a7b-2c4d6e8f0a13",
            registry: "npm",
            name: "example-lib",
            version: "1.0.6",
            advisory_id: "MAL-2026-000000",
            installed_at: "2026-12-24T03:02:00.000Z",
            created_at: "2026-12-25T00:10:00.000Z",
            ...SESSIONS,
            session_count: 1,
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
  {
    ...COMMON,
    method: "post",
    path: "/v1/workspace/package-security/alerts/{id}/resolution",
    operationId: "resolvePackageAlert",
    summary: "Resolve an alert about a malicious package",
    description:
      "Owners, signed in. The alert leaves `GET /v1/workspace/package-security/alerts` for every owner and is not raised again for that version. Writes a `resolve_package_alert` receipt. 404 for one that is not there or was resolved.",
    success: { status: 204, description: "The alert is resolved." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/blocks",
    operationId: "listPackageBlocks",
    summary: "The package versions sessions were refused",
    description:
      "Owners. One row for each version refused, the latest refusal first. A `known_malware` one is listed whoever's session asked for it, with its name, version and time and nothing of the session; `advisory_id` names what says so, and `version` is `*` where every version of the package is refused. A `release_too_new` one is listed by the sessions the caller may read alone, until `available_at`, when it can be taken; that is null where the registry does not say when the version was published. `allowance` is set while an owner lets the version in. `filter` keeps one reason, or with `allowed` those let in now. It changes nothing.",
    query: "ListPackageBlocksQuery",
    success: {
      status: 200,
      schema: "ListPackageBlocksResponse",
      description: "One page, the latest refusal first.",
      example: { items: [BLOCK], next_cursor: null },
    },
    errors: READ_ERRORS,
  },
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/block",
    operationId: "getPackageBlock",
    summary: "One refused package version and the sessions refused it",
    description: `Owners. The row \`GET /v1/workspace/package-security/blocks\` lists, with its sessions; 404 for one it would not list. ${WHOSE}`,
    query: "PackageBlockQuery",
    success: {
      status: 200,
      schema: "PackageBlockResponse",
      description: "The version, and its sessions.",
      example: { ...BLOCK, ...SESSIONS, session_count: 1 },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/installs",
    operationId: "listPackageInstalls",
    summary: "The package versions sessions took",
    description:
      "Owners. One row for each version the sessions the caller may read took from the public package registries, the latest first; `session_count` and `installed_at` are of those sessions alone. A version only other sessions took is not listed. `advisory_id` names what says a version is malicious where that was found after it was taken, resolved or not. `q` is looked for in the package's name, whatever the case. It changes nothing.",
    query: "ListPackageInstallsQuery",
    success: {
      status: 200,
      schema: "ListPackageInstallsResponse",
      description: "One page, the latest taken first.",
      example: { items: [INSTALL], next_cursor: null },
    },
    errors: READ_ERRORS,
  },
  {
    ...COMMON,
    method: "get",
    path: "/v1/workspace/package-security/install",
    operationId: "getPackageInstall",
    summary: "One package version taken and the sessions that took it",
    description: `Owners. The row \`GET /v1/workspace/package-security/installs\` lists, with its sessions; 404 for one it would not list. ${WHOSE}`,
    query: "PackageInstallQuery",
    success: {
      status: 200,
      schema: "PackageInstallResponse",
      description: "The version, and its sessions.",
      example: { ...INSTALL, ...SESSIONS },
    },
    errors: [400, 401, 403, 404, 503],
  },
  {
    ...COMMON,
    method: "post",
    path: "/v1/workspace/package-security/allowances",
    operationId: "allowPackage",
    summary: "Let a refused package version in",
    description:
      "Owners, signed in. From now on the workspace's sessions can take a version `GET /v1/workspace/package-security/blocks` lists: a `known_malware` one for 7 days, a `release_too_new` one until its `available_at`, or for 7 days without one. Letting one in for its age lets in no version known to be malicious. A version let in already answers with what lets it in, unchanged. Writes an `allow_package` receipt. 404 for a version the caller sees no refusal of.",
    body: "AllowPackageRequest",
    requestExample: {
      registry: "npm",
      name: "example-lib",
      version: "2.3.1",
      reason: "known_malware",
    },
    success: {
      status: 200,
      schema: "PackageAllowance",
      description: "What lets the version in, and until when.",
      example: {
        id: "7d0c5a1e-2f4b-4c9a-8e6d-1b3f5a7c9e02",
        created_by: "019a0000-0000-7000-8000-0000000000a1",
        created_at: "2026-12-24T04:00:00.000Z",
        expires_at: "2026-12-31T04:00:00.000Z",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  {
    ...COMMON,
    method: "delete",
    path: "/v1/workspace/package-security/allowances/{id}",
    operationId: "endPackageAllowance",
    summary: "Refuse a package version again",
    description:
      "Owners, signed in. The version is refused again from its next download on; what sessions took by then stays. Writes an `end_package_allowance` receipt. 404 for one that ran out or was taken back.",
    success: { status: 204, description: "The version is refused again." },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
] as const satisfies readonly RouteDeclaration[];
