import {
  dispatchWorkflowRequestSchema,
  dispatchWorkflowResponseSchema,
  githubWorkflowRunSchema,
  listSessionGitHubRefusalsResponseSchema,
  listSessionOutcomesResponseSchema,
  paginationQuerySchema,
  pullRequestReviewParamsSchema,
  rerunWorkflowRequestSchema,
  rerunWorkflowResponseSchema,
  sessionGitHubAttributionSchema,
  sessionIdParamsSchema,
  submitPullRequestReviewRequestSchema,
  submitPullRequestReviewResponseSchema,
  workflowRunParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  CONFLICTS,
  EXAMPLE_RECEIPT_ID,
  STOPPED_WRITES_NOTE,
} from "../shared.ts";

const GITHUB_WRITE_MEMBERS_ONLY =
  "With `reason_code: member_approval_only` when a guest, or someone who can't be confirmed as a member, asks for it in a session that counts as a member's work, signed in or with a personal key.";

const WORKFLOW_RUNS_RUN_ID_PARAMETER = "The GitHub Actions workflow run's id.";

export const githubWorkApi = defineApi({
  dispatchWorkflow: {
    method: "post",
    path: "/v1/sessions/{id}/github/workflow-dispatches",
    params: sessionIdParamsSchema,
    tag: "GitHub work",
    summary: "Start a workflow the agent's settings allow",
    description:
      "Starts a GitHub Actions run of `workflow` (a file under `.github/workflows/`) on `ref` in the session's repository. The agent's settings must turn on `actions` under the workspace ceiling and list the pair in its allowlist: `ref` matches an entry's `ref` glob (`*` does not cross `/`), or is the catalog entry's `branch` when the entry has no `ref`. A ref under `agent/` is refused (`agent_ref_refused`) whatever the allowlist says, and so is a branch an agent has ever pushed to or, the default branch aside, merged into (`pushed_ref_refused`); a person can start that run on GitHub. With `actions` off for the agent the call is refused `actions_off` (403), never passed to a person to approve. A call the session's GitHub policy refuses never reaches GitHub and leaves a `dispatch_workflow` receipt with the `reason_code`; GitHub refusing the `actions: write` token is `app_permission_missing` (409).\n\n`inputs` are checked for secrets, each of them, then go to GitHub as given; they are never stored: the receipt keeps the workflow, the ref and the input names only. A run GitHub reports back is recorded with the session, so a later rerun can prove the platform started it; `run` is null when GitHub did not name it.",
    scope: "write",
    auth: "session",
    body: dispatchWorkflowRequestSchema,
    requestExample: {
      workflow: "deploy-preview.yml",
      ref: "main",
      inputs: { environment: "preview" },
    },
    success: {
      status: 201,
      schema: dispatchWorkflowResponseSchema,
      description: "Started; the receipt and the run GitHub named.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        run: {
          id: 9012345678,
          html_url:
            "https://github.com/acme/sample-app/actions/runs/9012345678",
        },
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED", "SESSION_STOPPED"],
    },
    errorNotes: {
      FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY,
      SESSION_STOPPED: STOPPED_WRITES_NOTE,
      BAD_REQUEST:
        "Also when an input holds what looks like a secret (`refusal: secret_found`): `details.places` names the input and line of each, never the value, and no run was started.",
      BACKEND_UNAVAILABLE:
        "Here: the check of the inputs for secrets did not finish and no run was started (`refusal: secret_check_unfinished`), or GitHub refused or failed the dispatch; the message never repeats the inputs.",
    },
    idempotent: false,
  },
  getWorkflowRun: {
    method: "get",
    path: "/v1/sessions/{id}/github/workflow-runs/{run_id}",
    params: workflowRunParamsSchema,
    parameters: { run_id: WORKFLOW_RUNS_RUN_ID_PARAMETER },
    tag: "GitHub work",
    summary: "Read a workflow run in the session's repository",
    description:
      "Reads one Actions run: its status, conclusion, workflow file and branch. Needs `workflows` (workflow files and CI results) on for the agent under the workspace ceiling; any run in the repository can be read, not only ones the platform started.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: named("GitHubWorkflowRun", githubWorkflowRunSchema),
      description: "The run.",
      example: {
        id: 9012345678,
        status: "completed",
        conclusion: "failure",
        path: ".github/workflows/deploy-preview.yml",
        head_branch: "main",
        html_url: "https://github.com/acme/sample-app/actions/runs/9012345678",
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED"],
    },
    errorNotes: {
      NOT_FOUND: "Also when GitHub has no such run in the repository.",
    },
  },
  rerunWorkflow: {
    method: "post",
    path: "/v1/sessions/{id}/github/workflow-runs/{run_id}/rerun",
    params: workflowRunParamsSchema,
    parameters: { run_id: WORKFLOW_RUNS_RUN_ID_PARAMETER },
    tag: "GitHub work",
    summary: "Rerun a workflow run the platform started",
    description:
      "Reruns a run this platform dispatched, all jobs or only the failed ones (`failed_only`). A run the platform has no dispatch record of is refused (`run_ref_unprovable`), and so is one whose workflow and ref the settings' current allowlist no longer names (`workflow_not_allowed`) or whose branch an agent has pushed to or merged into since (`pushed_ref_refused`). Leaves a `rerun_workflow` receipt either way.",
    scope: "write",
    auth: "session",
    body: rerunWorkflowRequestSchema,
    requestExample: { failed_only: true },
    success: {
      status: 201,
      schema: rerunWorkflowResponseSchema,
      description: "Rerun requested; the receipt.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED", "SESSION_STOPPED"],
    },
    errorNotes: {
      FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY,
      SESSION_STOPPED: STOPPED_WRITES_NOTE,
    },
    idempotent: false,
  },
  getSessionGitHubAttribution: {
    method: "get",
    path: "/v1/sessions/{id}/github/attribution",
    params: sessionIdParamsSchema,
    tag: "GitHub work",
    summary: "Read whose name the session's commits carry",
    description:
      "How the session started (`trigger`: web, Slack, a personal key, an agent key or the operator) and what its commits carry. `co_author`: the person who started it linked a GitHub account, and commits end with `Co-authored-by` naming them. `unlinked`: a person started it but has no GitHub account linked. `app_only`: nobody started it (an agent key or the operator); commits carry only the App and the `Agent-Session` trailer. Read at the time asked: linking or unlinking later changes the answer, not commits already made.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: sessionGitHubAttributionSchema,
      description: "The attribution.",
      example: { trigger: "web", attribution: "co_author", login: "octocat" },
    },
    errors: [401, 403, 404, 503],
  },
  listSessionGitHubRefusals: {
    method: "get",
    path: "/v1/sessions/{id}/github/refusals",
    params: sessionIdParamsSchema,
    tag: "GitHub work",
    summary: "Read why GitHub work of the session was refused lately",
    description:
      "The session's latest refusals by the GitHub gate, newest first, at most 10: each refused clone, push, pull request, Actions call, review or merge leaves a failed receipt (`mint_github_token`, `dispatch_workflow`, `rerun_workflow`, `review_pull_request` or `merge_pull_request`), and this lists its `receipt_id`, `operation`, `purpose` and `reason_code` (a `GITHUB_REFUSED` reason such as `github_disabled` or `repository_not_allowed`). GitHub's own refusals of a call it received are not listed: they are the work's own receipt. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listSessionGitHubRefusalsResponseSchema,
      description: "The refusals, newest first.",
      example: {
        items: [
          {
            receipt_id: EXAMPLE_RECEIPT_ID,
            operation: "mint_github_token",
            purpose: "push",
            reason_code: "github_disabled",
            created_at: "2026-10-30T09:12:44.000Z",
          },
        ],
      },
    },
    errors: [401, 404, 503],
  },
  listSessionOutcomes: {
    method: "get",
    path: "/v1/sessions/{id}/outcomes",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary:
      "What the session made: the pull requests it opened and the reviews it submitted",
    description:
      "The session's outcomes, oldest first, `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. Each pull request the platform's pull request opening recorded is one `github_pull_request` outcome, written in the same transaction as its `open_pull_request` receipt (`receipt_id`); opening it again after a later push of the session answers the same pull request and adds none. Each review the session submitted is one `github_review` outcome, written in the same transaction as its `review_pull_request` receipt: `url` is the review's, `external_id` the review id, `state` always `submitted`, and `metadata` the pull request `number`, the `event`, the `commit_id` reviewed and `opened_by_session_id` (null for a pull request the platform did not open); never the review's body. Only the server writes outcomes.\n\nA pull request's `state` is `open`, `merged` or `closed` as GitHub last answered, at `state_checked_at` (null until the first answer): GitHub tells the platform nothing, so the platform reads each pull request again on an interval (every 5 minutes in its first day, hourly to 30 days, then daily; a closed one daily for 30 days; a merged one never). A failed read keeps the state and sets `check_error` (`not_found`, `forge_failed`, `github_refused`). `metadata.adopted` is true when the platform answered a pull request it did not create, already open for the session's branch, and null when unknown. `metadata.title` is the pull request's title cut to 200 characters, as the platform sent it or GitHub last answered; null until the first read of one the platform did not create, and on a row written before titles were kept until its next read, so a pull request already merged then keeps null. `metadata.file_changes` counts the files the merge `added` (GitHub's `added` and `copied`), `modified` (`modified`, `renamed` and `changed`) and `removed`, read once when the platform first saw the merge; it is null before the merge, and for one merged before they were recorded or whose files GitHub could not list whole (over 3,000 files, or a failed read). It is absent from a server older than the field. A review is never read again. Reading changes nothing.",
    scope: "read",
    auth: "session",
    query: paginationQuerySchema,
    success: {
      status: 200,
      schema: listSessionOutcomesResponseSchema,
      description: "A page of the outcomes, oldest first.",
      example: {
        next_cursor: null,
        items: [
          {
            id: "6c1f5b0e-2d7a-4e8b-9f3c-1a2b3c4d5e6f",
            type: "github_pull_request",
            url: "https://github.com/acme/sample-app/pull/12",
            repository_id: "sample-app",
            external_id: "12",
            state: "merged",
            state_changed_at: "2026-10-30T10:02:11.000Z",
            merged_at: "2026-10-30T10:01:58.000Z",
            closed_at: "2026-10-30T10:01:58.000Z",
            state_checked_at: "2026-10-30T10:02:11.000Z",
            check_error: null,
            metadata: {
              title: "Retry failed payment webhooks",
              head: "retry-failed-webhooks",
              base: "main",
              adopted: false,
              merge_commit_sha: "9f2c1e0b7a6d5c4b3a2918f7e6d5c4b3a2918f7e",
              additions: 42,
              deletions: 7,
              changed_files: 3,
              commits: 2,
              file_changes: { added: 1, modified: 2, removed: 0 },
            },
            created_at: "2026-10-30T09:40:03.000Z",
          },
          {
            id: "6c1f5b0e-2d7a-4e8b-9f3c-1a2b3c4d5e70",
            type: "github_review",
            url: "https://github.com/acme/sample-app/pull/9#pullrequestreview-2104",
            repository_id: "sample-app",
            external_id: "2104",
            state: "submitted",
            state_changed_at: "2026-10-30T10:20:00.000Z",
            merged_at: null,
            closed_at: null,
            state_checked_at: null,
            check_error: null,
            metadata: {
              number: 9,
              event: "APPROVE",
              commit_id: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
              opened_by_session_id: null,
            },
            created_at: "2026-10-30T10:20:00.000Z",
          },
        ],
      },
    },
    errors: [400, 401, 404, 503],
  },
  submitPullRequestReview: {
    method: "post",
    path: "/v1/sessions/{id}/github/pull-requests/{number}/reviews",
    params: pullRequestReviewParamsSchema,
    tag: "GitHub work",
    summary: "Review a pull request in the session's repository",
    description:
      "Submits a review (`APPROVE`, `REQUEST_CHANGES` or `COMMENT`) on pull request `number` of the session's repository with the workspace's reviewer App, a second App apart from the one that opens pull requests, since GitHub refuses an approval from a pull request's own author. Any open pull request in the repository can be reviewed, whoever opened it. The agent's GitHub settings must have `review` on under the workspace ceiling: with it off the call is refused (403 `GITHUB_REFUSED` `review_off`) and no token is asked for; without a reviewer App the call is refused (409 `GITHUB_REFUSED` `no_reviewer_app`). The token is the reviewer App's, scoped to this repository with `contents: read` and `pull_requests: write`.\n\n`commit_id` is the head the caller read and is required: GitHub files the review on that commit, so nothing pushed after the read is approved. The platform also reads the pull request first, and when its head is not `commit_id` it submits nothing and refuses with 409 `GITHUB_REFUSED` `stale_commit` (`error.details.head_sha` is the head it read). `body` (required unless `APPROVE`) goes to GitHub only, with mentions and cross-references neutralized and secret-shaped values replaced by `[REDACTED]`. Whether an approval satisfies the repository's required reviews is GitHub's rule, as are branch protection and CODEOWNERS. Leaves a `review_pull_request` receipt either way, naming the commit, the event and, when the platform opened the pull request, the session and agent that opened it; never the body.",
    scope: "write",
    auth: "session",
    body: submitPullRequestReviewRequestSchema,
    requestExample: {
      event: "APPROVE",
      commit_id: "9f2c1e0b7a6d5c4b3a2918f7e6d5c4b3a2918f7e",
    },
    success: {
      status: 201,
      schema: submitPullRequestReviewResponseSchema,
      description: "Submitted; the receipt and the review GitHub made.",
      example: {
        receipt_id: EXAMPLE_RECEIPT_ID,
        review: {
          id: 2345678901,
          html_url:
            "https://github.com/acme/sample-app/pull/12#pullrequestreview-2345678901",
        },
      },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: {
      403: ["FORBIDDEN", "GITHUB_REFUSED"],
      409: ["GITHUB_REFUSED", "SESSION_STOPPED"],
    },
    errorNotes: {
      FORBIDDEN: GITHUB_WRITE_MEMBERS_ONLY,
      SESSION_STOPPED: STOPPED_WRITES_NOTE,
      BACKEND_UNAVAILABLE:
        "Here: no token for the reviewer App (not installed on the repository; the receipt names the App), or GitHub refused or failed the review (a commit not in the pull request, an approval of the App's own pull request; the receipt has GitHub's status).",
    },
    idempotent: false,
  },
});
