import {
  adminClosePullRequestsRequestSchema,
  adminClosePullRequestsResponseSchema,
  commentPullRequestRequestSchema,
  commentPullRequestResponseSchema,
  endSessionPushRequestSchema,
  listPullRequestsResponseSchema,
  listSessionPushesResponseSchema,
  openPullRequestRequestSchema,
  openPullRequestResponseSchema,
  pullRequestParamsSchema,
  sessionIdParamsSchema,
  sessionPushParamsSchema,
  updatePullRequestRequestSchema,
  updatePullRequestResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  CONFLICTS,
  EXAMPLE_GIT_COMMIT,
  EXAMPLE_SESSION_ID,
  STOPPED_WRITES_NOTE,
} from "../shared.ts";

const WRITTEN_TO_GITHUB_NOTES = {
  SESSION_STOPPED: STOPPED_WRITES_NOTE,
  BAD_REQUEST:
    "Also when the text holds what looks like a secret (`refusal: secret_found`): `details.places` names the field and line of each, never the value, and nothing was sent.",
  BACKEND_UNAVAILABLE:
    "Here: the check of the text for secrets did not finish and nothing was sent (`refusal: secret_check_unfinished`), or GitHub refused or failed the call, after waiting out any rate limit it named (at most two retries).",
};

const EXAMPLE_SESSION_PUSH = {
  id: "5b9e2c17-4f3a-4d6e-8a1b-7c0d9e2f3a41",
  session_id: EXAMPLE_SESSION_ID,
  turn_id: "1",
  repository_id: "sample-app",
  ref: "refs/heads/add-retry-to-sync",
  previous_commit: null,
  commit: EXAMPLE_GIT_COMMIT,
  state: "pushed",
  reason: null,
  sent_at: "2026-10-11T08:30:00Z",
};

const EXAMPLE_PULL_REQUEST = {
  session_id: EXAMPLE_SESSION_ID,
  repository_id: "sample-app",
  number: 42,
  url: "https://github.com/acme/sample-app/pull/42",
  head: "add-retry-to-sync",
  base: "main",
  created_at: "2026-10-11T08:40:00Z",
  receipt_id: "a7b8c9d0-e1f2-4a3b-8c4d-5e6f7a8b9c0d",
};

export const pullRequestsApi = defineApi({
  adminCloseSessionPullRequests: {
    method: "post",
    path: "/v1/workspace/sessions/{id}/pull-requests/close",
    params: sessionIdParamsSchema,
    tag: "Owner",
    summary: "Close a frozen session's open pull requests",
    description:
      "Owners, signed in. Closes, as the GitHub App, each open pull request of a session whose requester was disabled. It reads nothing of the session: the answer is pull request numbers, states and addresses only. A pull request already closed or merged answers that state. One that could not be closed answers `open`, and `retryable` says whether sending the request again may close it. `urls` names the ones to close, so that one opened again on GitHub meanwhile is left alone. While an emergency stop holds or the session's execution is revoked nothing is written to GitHub, so each answers `open` until the stop is lifted; for an emergency stop it also carries `emergency_stopped` and `url`. In a session an owner stopped, they can be closed only from the console. The `justification` is recorded with the decision, and each pull request leaves a `close_pull_request` receipt. A session that is not frozen answers 404, as one that is not there does. A frozen session that began in a private channel is closed this way too.",
    auth: "session",
    body: adminClosePullRequestsRequestSchema,
    requestExample: { justification: "Offboarding, ticket OPS-12" },
    success: {
      status: 200,
      schema: adminClosePullRequestsResponseSchema,
      description: "Where each open pull request ended up.",
      example: {
        pull_requests: [
          {
            number: 7,
            state: "closed",
            url: "https://github.com/acme/app/pull/7",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["PULL_REQUEST_MISSING"] },
    errorNotes: {
      PULL_REQUEST_MISSING:
        "Here: an address in `urls` is not one on record for the session, so nothing was closed.",
    },
    idempotent: false,
  },
  listSessionPushes: {
    method: "get",
    path: "/v1/sessions/{id}/pushes",
    params: sessionIdParamsSchema,
    tag: "Pushes & pull requests",
    summary: "List what the session pushed",
    description:
      "Every branch and tag the session's own `git push` sent to GitHub, newest first, at most 200. A row is written before the send. `state` is `sent` until the end is known. It becomes `pushed`, or `refused` with GitHub's reason in `reason`. When the answer never came, GitHub is asked from five minutes on, for 30 days: a push it does not have becomes `refused` with `reason` `not_on_github`, and one it does not settle has `unconfirmed`. A push refused before it was sent has no row; its `push` receipt says why.\n\nA push an earlier version had taken to send later is here too, under the id it had, with `turn_id` null. An update ends the ones still waiting: `refused` with `reason` `server_updated` was not sent; `pushed` with `pull_request_not_opened` is on GitHub without its pull request; `pushed` with `pull_request_unknown` is on GitHub, and nobody learned whether its pull request is open.",
    scope: "read",
    success: {
      status: 200,
      schema: listSessionPushesResponseSchema,
      description: "The session's pushes.",
      example: { items: [EXAMPLE_SESSION_PUSH] },
    },
    errors: [401, 404, 503],
  },
  endSessionPush: {
    method: "post",
    path: "/v1/sessions/{id}/pushes/{push_id}/end",
    params: sessionPushParamsSchema,
    tag: "Pushes & pull requests",
    summary: "Say how an unconfirmed push ended",
    description:
      "For a signed-in person who may send the session a message and looked at GitHub; API keys are refused. Ends a push whose list item has `unconfirmed` as `pushed` or `refused`, with `reason` `said_by_person`. Only the record changes and nothing is sent to GitHub. Leaves a `push` receipt that names the person, with `said_by_person`.",
    auth: "session",
    scope: "write",
    idempotent: false,
    body: endSessionPushRequestSchema,
    requestExample: { pushed: true },
    success: {
      status: 200,
      schema: listSessionPushesResponseSchema,
      description: "The session's pushes after it.",
      example: { items: [EXAMPLE_SESSION_PUSH] },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 403: ["FORBIDDEN"], 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      NOT_FOUND: "Also when `push_id` names no push of the session.",
      REVISION_CONFLICT:
        "The push's end is known by now, or GitHub is still to be asked.",
    },
  },
  listPullRequests: {
    method: "get",
    path: "/v1/sessions/{id}/pull-requests",
    params: sessionIdParamsSchema,
    tag: "Pushes & pull requests",
    summary: "List the session's pull requests",
    description:
      "The pull requests the session opened or took over, newest first, as they were recorded. `GET /v1/sessions/{id}/outcomes` says which are merged or closed.",
    scope: "read",
    success: {
      status: 200,
      schema: listPullRequestsResponseSchema,
      description: "The session's pull requests.",
      example: { items: [EXAMPLE_PULL_REQUEST] },
    },
    errors: [401, 404, 503],
  },
  openPullRequest: {
    method: "post",
    path: "/v1/sessions/{id}/pull-requests",
    params: sessionIdParamsSchema,
    tag: "Pushes & pull requests",
    summary: "Open a pull request from a branch the session pushed",
    description:
      "Opens a pull request on the repository's forge (GitHub or GHES) from the branch `head` into `base`, or into the catalog entry's `branch` when the call names none. `repository_id` (default: the session's own) names the repository. Only a branch this session pushed, and that still holds the commit it pushed, opens one: a branch it never pushed is refused with `PUSH_NOT_PUSHED`, and one that holds another commit now with `REVISION_CONFLICT` and `refusal: head_moved`. A `base` the repository does not have is refused with `NOT_FOUND` and `refusal: base_not_found`; the pull request is not opened into another branch in its place. The platform calls GitHub with its own credential: an installation token of the catalog's GitHub App, scoped to this repository with `contents: read` and `pull_requests: write`.\n\nThe content is the structured fields `summary`, `changes`, `rationale`, `testing`, `notes` and `related`, or the legacy `body` text, never both. The platform lays the fields out on the repository's pull request template when its default branch has one (`.github/`, the repository root or `docs/`, a `pull_request_template.md` or the one file of a `PULL_REQUEST_TEMPLATE/` directory; read at the default branch's commit as it is when the request is handled, never from the pull request's own branch), under the template's headings or at its `<!-- werft:slot summary -->` lines, keeping the template's own text, comments and checkboxes; otherwise on its default template, a heading per field that has content, in English. A template that is over 16 KiB, not a plain UTF-8 file, ambiguous (several in a directory), unreadable, or written with HTML, tables, reference definitions or comments that share a row with text is passed over for the default template, and the pull request still opens; `body_source.kind` is `repository` with the template's `path`, or `platform` with `skipped` saying why, and the receipt's `template` records the commit, path and blob read. The template's own mentions, closing keywords and references are broken like the fields', a secret-shaped value is replaced like theirs, and it cannot pass for the platform's tail. On either layout, `related` items become `Closes #N` (an issue of the pull request's own repository, when `closes` is true) or `Refs owner/repo#N`, written by the platform from the catalog, and an item whose `repository_id` the session's catalog does not have is left out (`body_source.related_dropped` counts them). A legacy `body` is used as written. `body_source` says which one the platform wrote, and is null when the pull request was already open and its body was left alone.\n\n`title` (default `Agent session <session-id>`) and the text are cleaned before GitHub sees them: `@` mentions, cross-repository references (`owner/repo#N`), closing keywords (`Closes #N` and the like) and HTML comments are broken with a zero-width space, a secret-shaped value (a private key block whole) is replaced by `[REDACTED]`, an engine's own signature line (Claude Code's `Generated with` link) is removed, and the body is cut to GitHub's limit, the last fields first. The body ends with a line naming the session and the commit. This call never approves, merges or asks for reviews. A session's agent merges a pull request, whoever opened it, with the built-in `github` MCP server's `merge_pull_request`, only while the agent's GitHub settings and the workspace allow it.\n\nSafe to retry: a branch has at most one open pull request. When GitHub already has an open one for the branch, on the pushed commit, it is answered with `created: false` (200). An open one into another branch than the `base` of the call is left as it is: `REVISION_CONFLICT` with `refusal: base_differs` and its `number`, `url` and `base`. Every attempt, refused ones included, leaves an `open_pull_request` receipt; `receipt_id` names this one, and a refusal's `error.details.receipt_id` names it.\n\nA verified credential that holds `sessions:approve` opens one. One that may only submit to the session (an agent's key without `sessions:approve`, or the key that started the session) opens one too, since the branch was already pushed. The token is issued through the agent's GitHub settings: with GitHub off for the agent, or the repository outside its agent settings, the call is refused with `GITHUB_REFUSED`. Worker credentials are not accepted on `/v1` (401).",
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: openPullRequestRequestSchema,
    requestExample: {
      head: EXAMPLE_PULL_REQUEST.head,
      title: "Add retry to the sync job",
    },
    success: {
      status: 201,
      schema: openPullRequestResponseSchema,
      description:
        "The pull request: 201 when this call opened it, 200 with `created: false` when it was already open.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        created: true,
        body_source: { kind: "platform" },
        receipt_id: EXAMPLE_PULL_REQUEST.receipt_id,
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "PUSH_NOT_PUSHED",
        "REVISION_CONFLICT",
        "CATALOG_MISMATCH",
        "GITHUB_REFUSED",
        "SESSION_STOPPED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, or the repository has no GitHub credential (a GitHub App).",
      REVISION_CONFLICT:
        "Here: the branch holds another commit than the one the session pushed (`refusal: head_moved`), or its pull request is open into another branch than `base` (`base_differs`).",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
  updatePullRequest: {
    method: "patch",
    path: "/v1/sessions/{id}/pull-requests/{number}",
    params: pullRequestParamsSchema,
    tag: "Pushes & pull requests",
    summary: "Change, close or reopen a pull request of the session",
    description:
      'Changes the title or the body of a pull request the session opened or took over, and closes it without merging (`state: "closed"`) or opens it again (`"open"`). `repository_id` (default: the session\'s own) names the repository. Each structured field given replaces its own part of the body, an empty one takes the part out, and a field left out stays as it is; `body` replaces the whole. The text is cleaned and laid out as when a pull request is opened; the body keeps its last line naming the session and the commit. `changed` says whether this call closed or reopened it. A merged pull request is neither closed nor reopened: `PULL_REQUEST_MERGED`. One the session took over is not closed: `GITHUB_REFUSED` with `details.reason_code` `not_own_pull_request`.\n\nEvery attempt, refused ones included, leaves an `update_pull_request` receipt. The same credentials as opening the pull request are needed.',
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: updatePullRequestRequestSchema,
    requestExample: { title: "Add retry to the sync job" },
    success: {
      status: 200,
      schema: updatePullRequestResponseSchema,
      description: "The pull request as this call left it.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        body_source: null,
        state: "open",
        changed: false,
        receipt_id: "c9d0e1f2-a3b4-4c5d-8e6f-7a8b9c0d1e2f",
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "PULL_REQUEST_MISSING",
        "PULL_REQUEST_MERGED",
        "REVISION_CONFLICT",
        "CATALOG_MISMATCH",
        "GITHUB_REFUSED",
        "SESSION_STOPPED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, or the repository has no GitHub credential.",
      PULL_REQUEST_MISSING:
        "Here: the session has no pull request of that number in the repository.",
      REVISION_CONFLICT:
        "Here: where a part given ends in the body on GitHub cannot be told (`refusal: body_part_unclear`), or the body has no room for it (`body_full`). Nothing was changed.",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
  commentPullRequest: {
    method: "post",
    path: "/v1/sessions/{id}/pull-requests/{number}/comments",
    params: pullRequestParamsSchema,
    tag: "Pushes & pull requests",
    summary: "Comment on a pull request of the session",
    description:
      "Posts a comment on a pull request the session opened or took over. With a `marker` it edits the comment the session posted before with the same one, so a progress note is updated in place instead of piling up: such a comment carries a hidden line `<!-- werft:<session-id>:<marker> -->` that finds it again. `body` is cleaned the same way as a pull request body.\n\nEvery attempt, refused ones included, leaves a `comment_pull_request` receipt with the actor, the pull request, the comment id and `created`. The same credentials as opening the pull request are needed.",
    scope: "approve",
    scopeCheckedBy: "service",
    idempotent: false,
    body: commentPullRequestRequestSchema,
    requestExample: {
      body: "Tests pass on the pushed commit.",
      marker: "status",
    },
    success: {
      status: 201,
      schema: commentPullRequestResponseSchema,
      description:
        "The comment: 201 when this call posted it, 200 with `created: false` when it edited the marked one.",
      example: {
        pull_request: EXAMPLE_PULL_REQUEST,
        comment: {
          id: 2401,
          url: "https://github.com/acme/sample-app/pull/42#issuecomment-2401",
          marker: "status",
          created: true,
        },
        receipt_id: "b8c9d0e1-f2a3-4b4c-9d5e-6f7a8b9c0d1e",
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: [
        "PULL_REQUEST_MISSING",
        "CATALOG_MISMATCH",
        "GITHUB_REFUSED",
        "SESSION_STOPPED",
      ],
    },
    errorNotes: {
      FORBIDDEN:
        "Also when the principal holds neither `sessions:approve` nor `sessions:write`, the deployment does not authenticate callers, or the repository has no GitHub credential.",
      PULL_REQUEST_MISSING:
        "Here: the session has no pull request of that number in the repository.",
      CATALOG_MISMATCH: "Here: the repository is no longer registered.",
      ...WRITTEN_TO_GITHUB_NOTES,
    },
  },
});
