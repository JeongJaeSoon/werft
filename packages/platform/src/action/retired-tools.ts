/**
 * What to do instead of a GitHub tool an earlier version served. A session
 * from before keeps its conversation, so its model may still call one.
 */
const RETIRED_GITHUB_TOOLS = {
  request_push:
    "Push the branch with `git push` in Bash, then open the pull request with `open_pull_request`, naming that branch as `head`.",
  get_push_request:
    "`git push` answers at once whether the branch reached GitHub. A push asked for with `request_push` before the update has ended: look at the branch on GitHub with `git ls-remote`, and push it again with `git push` when it is not there.",
  get_pull_request:
    "Read the pull request with `gh api repos/<owner>/<repo>/pulls/<number>` in Bash.",
  get_workflow_run:
    "Read the run with `gh api repos/<owner>/<repo>/actions/runs/<run id>` in Bash, or have `wait` wake this session when it ends.",
  get_ci_status:
    "Read the checks with `gh api repos/<owner>/<repo>/commits/<commit>/check-runs` in Bash, or have `wait` wake this session when that commit's CI ends.",
  close_pull_request:
    "Use `update_pull_request` with the pull request's `number` and `state` `closed`; for one this session did not open, `close_other_pull_request`.",
  reopen_pull_request:
    "Use `update_pull_request` with the pull request's `number` and `state` `open`.",
} as const;

/** What to do instead of the tool of that name; null when none was removed. */
export function retiredTool(name: unknown): string | null {
  return typeof name === "string" && Object.hasOwn(RETIRED_GITHUB_TOOLS, name)
    ? RETIRED_GITHUB_TOOLS[name as keyof typeof RETIRED_GITHUB_TOOLS]
    : null;
}
