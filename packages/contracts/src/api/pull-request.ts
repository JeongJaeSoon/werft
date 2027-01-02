import { z } from "zod";

import {
  receiptIdSchema,
  sessionIdSchema,
  timestampSchema,
} from "../shared/index.ts";
import { pushReasonCodeSchema, pushRequestIdSchema } from "./push-request.ts";

/** A pull request a session opened, or took over, for a branch it pushed. */
export const pullRequestSchema = z.object({
  session_id: sessionIdSchema,
  repository_id: z.string().min(1),
  number: z.number().int().positive(),
  url: z.url(),
  head: z.string().min(1),
  base: z.string().min(1),
  created_at: timestampSchema,
  // The `open_pull_request` receipt of the call that recorded it.
  receipt_id: receiptIdSchema,
});

export const PULL_REQUEST_STATE_VALUES = ["open", "closed"] as const;
export const pullRequestStateSchema = z.enum(PULL_REQUEST_STATE_VALUES);

/** GitHub's merge methods, in the order one is picked when none is named. */
export const PULL_REQUEST_MERGE_METHOD_VALUES = [
  "squash",
  "merge",
  "rebase",
] as const;
export const pullRequestMergeMethodSchema = z.enum(
  PULL_REQUEST_MERGE_METHOD_VALUES,
);
export type PullRequestMergeMethod = z.infer<
  typeof pullRequestMergeMethodSchema
>;

/**
 * Where the body the platform wrote came from: `agent` is the legacy `body`
 * as written, `platform` the default template, `repository` the repository's
 * template, with its path (`skipped` says why one was passed over).
 */
export const PULL_REQUEST_BODY_SOURCE_KINDS = [
  "repository",
  "agent",
  "platform",
] as const;
/**
 * Why a repository's template was passed over for the platform's default.
 * `unbalanced_comment` also covers markup the platform cannot put text around
 * safely, such as an HTML tag split over lines.
 */
export const PULL_REQUEST_TEMPLATE_SKIP_VALUES = [
  "too_large",
  "not_file",
  "not_utf8",
  "unbalanced_comment",
  "multiple",
  "read_failed",
] as const;

/**
 * Which template a rendering used, for the receipt: the default branch's
 * commit the repository was read at (null when that read failed), and the
 * path and blob when one was used or the reason it was skipped. Never the
 * template's text.
 */
export const pullRequestTemplateRecordSchema = z.object({
  commit: z.string().nullable(),
  path: z.string().optional(),
  blob_sha: z.string().optional(),
  skipped: z.enum(PULL_REQUEST_TEMPLATE_SKIP_VALUES).optional(),
});
export type PullRequestTemplateRecord = z.infer<
  typeof pullRequestTemplateRecordSchema
>;

export const pullRequestBodySourceSchema = z.object({
  kind: z.enum(PULL_REQUEST_BODY_SOURCE_KINDS),
  path: z.string().optional(),
  skipped: z.string().optional(),
  // `related` items the platform left out: another repository the session
  // does not have, or one it cannot name.
  related_dropped: z.number().int().nonnegative().optional(),
});
export type PullRequestBodySource = z.infer<typeof pullRequestBodySourceSchema>;

/** What `merge_pull_request` answers. */
export const mergePullRequestResponseSchema = z.object({
  repository_id: z.string().min(1),
  number: z.number().int().positive(),
  url: z.url(),
  merged: z.literal(true),
  // False when the pull request was already merged on that commit.
  changed: z.boolean(),
  head_sha: z.string(),
  merge_commit_sha: z.string().nullable(),
  // Null when this call did not merge it itself.
  method: pullRequestMergeMethodSchema.nullable(),
  receipt_id: receiptIdSchema,
});

export const openPullRequestResponseSchema = z.object({
  pull_request: pullRequestSchema,
  // False when the pull request was already open and this call only
  // answered it.
  created: z.boolean(),
  // Null when this call wrote no body (the pull request was already open).
  body_source: pullRequestBodySourceSchema.nullable(),
  receipt_id: receiptIdSchema,
});

/** The session's pull requests, newest first. */
export const listPullRequestsResponseSchema = z.object({
  items: z.array(pullRequestSchema),
});
export type ListPullRequestsResponse = z.infer<
  typeof listPullRequestsResponseSchema
>;

export const pullRequestCommentSchema = z.object({
  id: z.number().int().positive(),
  url: z.url(),
  // Null for a comment posted without one.
  marker: z.string().nullable(),
  created: z.boolean(),
});

export const updatePullRequestResponseSchema = z.object({
  pull_request: pullRequestSchema,
  // Null when the call left the body as it was (a title or a state only).
  body_source: pullRequestBodySourceSchema.nullable(),
  // As GitHub left it, and whether this call closed or reopened it.
  state: pullRequestStateSchema,
  changed: z.boolean(),
  receipt_id: receiptIdSchema,
});

export const closeOtherPullRequestResponseSchema = z.object({
  repository_id: z.string().min(1),
  number: z.number().int().positive(),
  url: z.url(),
  // As GitHub left it, and whether this call closed it.
  state: pullRequestStateSchema,
  changed: z.boolean(),
  receipt_id: receiptIdSchema,
});
export type CloseOtherPullRequestResponse = z.infer<
  typeof closeOtherPullRequestResponseSchema
>;

export const commentPullRequestResponseSchema = z.object({
  pull_request: pullRequestSchema,
  comment: pullRequestCommentSchema,
  receipt_id: receiptIdSchema,
});

/** What the agent's answer to a comment that called it came to. */
export const answerCommentResponseSchema = z.object({
  comment_id: z.number().int().positive(),
  receipt_id: receiptIdSchema,
});
export type AnswerCommentResponse = z.infer<typeof answerCommentResponseSchema>;

// Why opening or commenting on a pull request was refused, as its receipt
// and error details say.
export const PULL_REQUEST_REFUSAL_VALUES = [
  "missing_scope",
  "unverified_principal",
  "not_found",
  // The session has no repository of its own and the call names none.
  "no_repository",
  // This session has not pushed the branch, or not what it holds now.
  "not_pushed",
  "catalog_changed",
  "no_forge",
  // The session has no pull request of that number.
  "no_pull_request",
  "forge_failed",
  "github_settings_unsupported",
  // The GitHub gate refused the token; `reason_code` says why.
  "github_refused",
  // Closing or reopening a pull request that was merged.
  "pull_request_merged",
  // Merging one, or closing one the session did not open: its title or who
  // opened it is not what the call, and so the person deciding, was given.
  "pull_request_differs",
  // The branch, or its pull request, is on another commit than the one this
  // session pushed or the call names.
  "head_moved",
  // Opening into a branch the caller named: the repository has no such branch.
  "base_not_found",
  // The branch's pull request is open, or being opened, into another one.
  "base_differs",
  // Taking over the branch's pull request: the session whose work it is runs.
  "pull_request_busy",
  // Merging: GitHub will not merge it now (checks, reviews, conflicts, draft).
  "merge_blocked",
  "pull_request_closed",
  // Changing a part of the body: where the part ends cannot be told, or the
  // body has no room for it.
  "body_part_unclear",
  "body_full",
  // The text holds what looks like a secret; `places` says where.
  "secret_found",
  "secret_check_unfinished",
] as const;
export const pullRequestRefusalSchema = z.enum(PULL_REQUEST_REFUSAL_VALUES);

/** Refusals only receipts from an earlier version name. */
export const RETIRED_PULL_REQUEST_REFUSAL_VALUES = [
  "superseded",
  "intent_ended",
  "body_changed",
  "body_unverified",
  "body_too_long",
  // After a push request's push, which was to open one.
  "closed_unrecorded",
  "duplicate_pull_request",
  "catalog_changed",
  "target_refused",
  "github_refused",
  "agent_deleted",
  "no_forge",
  "forge_failed",
  "lookup_failed",
  "lease_expired",
  "intent_invalid",
  "server_updated",
] as const;

/**
 * `result` of an `open_pull_request`, `update_pull_request`,
 * `comment_pull_request` or `merge_pull_request` receipt, and of the
 * `close_pull_request` that an owner's close and the close of one the session
 * did not open leave. Fields the attempt never learned are null.
 */
export const pullRequestReceiptResultSchema = z.object({
  // Only on receipts from when a pull request came from a push request.
  push_request_id: pushRequestIdSchema.nullable().optional(),
  verdict: z.enum(["allow", "refuse"]),
  refusal: z
    .enum([
      ...PULL_REQUEST_REFUSAL_VALUES,
      ...RETIRED_PULL_REQUEST_REFUSAL_VALUES,
    ])
    .nullable(),
  repository_id: z.string().nullable(),
  number: z.number().int().nullable(),
  url: z.string().nullable(),
  head: z.string().nullable(),
  base: z.string().nullable(),
  created: z.boolean().nullable(),
  // A comment receipt only.
  comment_id: z.number().int().nullable().optional(),
  comment_url: z.string().nullable().optional(),
  marker: z.string().nullable().optional(),
  reason_code: pushReasonCodeSchema.nullable().optional(),
  // A merge refused with `merge_off` only: which side has merging off.
  off_in: z.enum(["agent", "ceiling", "both"]).nullable().optional(),
  // An update, close or reopen receipt only: the state after the call, and
  // whether this call changed it.
  state: pullRequestStateSchema.nullable().optional(),
  changed: z.boolean().nullable().optional(),
  // A merge receipt only.
  merged: z.boolean().nullable().optional(),
  head_sha: z.string().nullable().optional(),
  merge_commit_sha: z.string().nullable().optional(),
  method: pullRequestMergeMethodSchema.nullable().optional(),
  // GitHub did not answer the write, which may have been done all the same.
  unanswered: z.literal(true).optional(),
  // An open or update receipt whose body came from structured fields.
  template: pullRequestTemplateRecordSchema.optional(),
});

export type PullRequest = z.infer<typeof pullRequestSchema>;
export type UpdatePullRequestResponse = z.infer<
  typeof updatePullRequestResponseSchema
>;
export type OpenPullRequestResponse = z.infer<
  typeof openPullRequestResponseSchema
>;
export type CommentPullRequestResponse = z.infer<
  typeof commentPullRequestResponseSchema
>;
export type PullRequestState = z.infer<typeof pullRequestStateSchema>;
export type MergePullRequestResponse = z.infer<
  typeof mergePullRequestResponseSchema
>;
export type PullRequestRefusal = z.infer<typeof pullRequestRefusalSchema>;
export type PullRequestReceiptResult = z.infer<
  typeof pullRequestReceiptResultSchema
>;
