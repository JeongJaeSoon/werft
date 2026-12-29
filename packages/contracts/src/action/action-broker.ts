import { z } from "zod";

/**
 * The result envelope of every tool the action-broker serves. A tool answers `{ ok: true, result }` or
 * `{ ok: false, refusal }`. There is no `message`: what a refusal means is
 * its `code`, who refused is `by`, and `details` carries ids, limits and
 * outside text as data.
 */
export const ACTION_REFUSAL_BY_VALUES = [
  "policy",
  "person",
  "platform",
  "github",
] as const;
export const actionRefusalBySchema = z.enum(ACTION_REFUSAL_BY_VALUES);
export type ActionRefusalBy = z.infer<typeof actionRefusalBySchema>;

export const ACTION_REFUSAL_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

export const actionRefusalSchema = z
  .object({
    code: z.string().regex(ACTION_REFUSAL_CODE_PATTERN),
    by: actionRefusalBySchema,
    // True only when the same call, unchanged, can succeed later.
    retryable: z.boolean(),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ActionRefusal = z.infer<typeof actionRefusalSchema>;

/** The envelope around one tool's result schema. */
export function actionResultSchema<T extends z.ZodType>(result: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), result }).strict(),
    z.object({ ok: z.literal(false), refusal: actionRefusalSchema }).strict(),
  ]);
}
export type ActionResult<T> =
  | { ok: true; result: T }
  | { ok: false; refusal: ActionRefusal };

/** Who refuses under a code, and whether the same call may succeed later. */
export type ActionRefusalSpec = {
  by: ActionRefusalBy;
  retryable: boolean;
};

export const actionRefusalSpec = (
  by: ActionRefusalBy,
  retryable = false,
): ActionRefusalSpec => ({ by, retryable });

const byServer = actionRefusalSpec("platform");
const byServerForNow = actionRefusalSpec("platform", true);
const byPolicy = actionRefusalSpec("policy");
const byGitHub = actionRefusalSpec("github");
const byGitHubForNow = actionRefusalSpec("github", true);

/**
 * Every refusal code a tool may carry, with the `by` and `retryable` the code
 * fixes. A tool lists the codes it can produce; a tool that needs another value
 * for a code overrides it there. `PULL_REQUEST_REFUSAL_VALUES` keep their
 * names: a new value there needs a row here (the contracts test fails without
 * one).
 */
export const ACTION_REFUSAL_CODES = {
  validation_error: byServer,
  internal_error: byServer,
  forbidden: byServer,
  missing_scope: byServer,
  unverified_principal: byServer,
  not_found: byServer,
  no_pull_request: byServer,
  no_forge: byServer,
  catalog_changed: byServer,
  github_settings_unsupported: byServer,
  pull_request_merged: byServer,
  pull_request_differs: byServer,
  session_stopped: byServer,
  lease_expired: byServerForNow,
  // The branch's commit is not one this session pushed; the same call can
  // succeed once it is.
  not_pushed: byServerForNow,
  // The branch, or its pull request, is on another commit than the one this
  // session pushed or the call names.
  head_moved: byGitHub,
  // `open_pull_request.base`: no such branch, or the branch's pull request is
  // into another one already. Neither opens nor changes a pull request.
  base_not_found: byServer,
  base_differs: byServer,
  // The text a call writes on GitHub, checked as a push is; none of it went.
  secret_found: byServer,
  secret_check_unfinished: byServerForNow,
  merge_off: byPolicy,
  // GitHub will not merge it yet (checks, reviews, conversations, conflicts);
  // call again once that changes.
  merge_blocked: byGitHubForNow,
  // The pull request was closed without merging; reopen it first.
  pull_request_closed: byServer,
  no_repository: byPolicy,
  repository_not_allowed: byPolicy,
  allowed_in_newer_settings: byPolicy,
  // `attach_repository`: not the repository the call says the person named.
  not_the_requested_repository: byServer,
  github_disabled: byPolicy,
  feature_off: byPolicy,
  github_refused: byGitHub,
  // The pull request head is no longer the commit the review names.
  stale_commit: byGitHub,
  forge_failed: byGitHubForNow,
  backend_unavailable: byGitHubForNow,
} as const satisfies Record<string, ActionRefusalSpec>;
export type ActionRefusalCode = keyof typeof ACTION_REFUSAL_CODES;
