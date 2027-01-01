import { githubWebhookResponseSchema } from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";

export const githubWebhookApi = defineApi({
  receiveGitHubWebhook: {
    method: "post",
    path: "/v1/github/webhook",
    tag: "GitHub callbacks",
    summary: "GitHub's webhook URL for the workspaces' GitHub Apps",
    description:
      "Called by GitHub, not by people: an App's webhook points here (`<webhook_public_url>/v1/github/webhook`, saved with PUT /v1/github-webhook-settings), one URL for every App. `X-GitHub-Hook-Installation-Target-ID` names the App; the raw body, read up to 1 MiB (413 above that), must carry an `X-Hub-Signature-256` that one stored webhook secret of that App verifies, compared in constant time, before anything in it is read. A missing or wrong signature, or an App with no secret stored, answers 401 and starts nothing. A signed `push` is read only for `installation.id`, `repository.id` and `ref`, and wakes the check of every skill repository read through `installation` of a connection whose secret verified it, with that installation and repository (by id), following the branch or tag `ref` names, with a skill switched on and not last stopped by `access_lost` or `owner_changed`; a repository read as `public` takes no push. The check is the one **Check now** runs, with `last_sync.trigger.kind` `push`: it asks GitHub again, before any of the repository's data, whether an installation of its App still covers it, unsuspended and granted contents, resolves the ref itself and never uses the commit or files the body names, and what passes waits for an owner's approval. Pushes that arrive while a check of the repository runs fold into one more run. It answers 202 before the checks run. A signed `pull_request`, `pull_request_review`, `pull_request_review_comment`, `issue_comment` on a pull request or finished `check_suite` is read only for `repository.id`, the pull request's number and the commit, and has the pull request read from GitHub now when it is the work of a session in a workspace whose secret verified it; what a review, comment or check says is never taken from the body. A review or a comment an App wrote has nothing read. Any other event, or one that matches nothing, answers 202 and wakes nothing. Deliveries are not deduplicated by `X-GitHub-Delivery`: what is read is GitHub as it is now, however often one arrives. A signed delivery is never refused for how many there are. An App this server has not found before is looked up at most 1,000 times a minute together with every other such App (429 above that).",
    auth: "public",
    success: {
      status: 202,
      schema: named("GitHubWebhookResponse", githubWebhookResponseSchema),
      description: "Signed; checks run after the answer.",
      example: { accepted: true },
    },
    errors: [401, 413, 429],
    idempotent: false,
  },
});
