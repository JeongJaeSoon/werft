import { z } from "zod";

import { pullRequestNumberSchema } from "../github/github-repository.ts";
import {
  receiptIdSchema,
  sessionIdParamsSchema,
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

export const PULL_REQUEST_TITLE_REQUEST_MAX = 1000;
export const PULL_REQUEST_TEXT_REQUEST_MAX = 60_000;

export const PULL_REQUEST_FIELD_TEXT_MAX = 8000;
export const PULL_REQUEST_CHANGES_MAX = 50;
export const PULL_REQUEST_CHANGE_TEXT_MAX = 1000;
export const PULL_REQUEST_RELATED_MAX = 20;

/** One issue the pull request relates to; the platform writes the reference. */
export const relatedIssueSchema = z
  .object({
    number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    // Omitted: the pull request's own repository.
    repository_id: z.string().min(1).max(128).optional(),
    // Only an issue of the pull request's own repository is closed on merge.
    // Left out is false; optional rather than defaulted so a client's input
    // type does not require it.
    closes: z.boolean().optional(),
  })
  .strict();
export type RelatedIssue = z.infer<typeof relatedIssueSchema>;

/**
 * The content the agent gives; the platform lays it out. `body` is the
 * legacy free-text form and excludes the structured fields.
 */
export const PULL_REQUEST_STRUCTURED_FIELDS = [
  "summary",
  "changes",
  "rationale",
  "testing",
  "notes",
  "related",
] as const;

const pullRequestContentShape = {
  title: z
    .string()
    .trim()
    .min(1)
    .max(PULL_REQUEST_TITLE_REQUEST_MAX)
    .optional(),
  summary: z.string().max(PULL_REQUEST_FIELD_TEXT_MAX).optional(),
  changes: z
    .array(z.string().min(1).max(PULL_REQUEST_CHANGE_TEXT_MAX))
    .max(PULL_REQUEST_CHANGES_MAX)
    .optional(),
  rationale: z.string().max(PULL_REQUEST_FIELD_TEXT_MAX).optional(),
  testing: z.string().max(PULL_REQUEST_FIELD_TEXT_MAX).optional(),
  notes: z.string().max(PULL_REQUEST_FIELD_TEXT_MAX).optional(),
  related: z.array(relatedIssueSchema).max(PULL_REQUEST_RELATED_MAX).optional(),
  // Legacy: the whole body as text.
  body: z.string().max(PULL_REQUEST_TEXT_REQUEST_MAX).optional(),
};

type PullRequestContentInput = {
  body?: string | undefined;
  summary?: string | undefined;
  changes?: readonly string[] | undefined;
  rationale?: string | undefined;
  testing?: string | undefined;
  notes?: string | undefined;
  related?: readonly RelatedIssue[] | undefined;
};

/** Whether any structured field is present. */
export function hasStructuredFields(value: PullRequestContentInput): boolean {
  return PULL_REQUEST_STRUCTURED_FIELDS.some(
    (field) => value[field] !== undefined,
  );
}

/** Field strings add up to at most the legacy body's limit (GitHub's is 65,536). */
export function structuredFieldsLength(value: PullRequestContentInput): number {
  return (
    (value.summary?.length ?? 0) +
    (value.rationale?.length ?? 0) +
    (value.testing?.length ?? 0) +
    (value.notes?.length ?? 0) +
    (value.changes?.reduce((sum, change) => sum + change.length, 0) ?? 0)
  );
}

function checkContent(value: PullRequestContentInput, ctx: z.RefinementCtx) {
  if (value.body !== undefined && hasStructuredFields(value)) {
    ctx.addIssue({
      code: "custom",
      message: "Give body or the structured fields, not both",
      path: ["body"],
    });
  }
  if (structuredFieldsLength(value) > PULL_REQUEST_TEXT_REQUEST_MAX) {
    ctx.addIssue({
      code: "custom",
      message: `The fields add up to more than ${PULL_REQUEST_TEXT_REQUEST_MAX} characters`,
    });
  }
}

/** `/v1/sessions/{id}/pull-requests/{number}` and what is under it. */
export const pullRequestParamsSchema = sessionIdParamsSchema.extend({
  number: z
    .string()
    .regex(/^[1-9][0-9]{0,9}$/)
    .transform(Number)
    .pipe(pullRequestNumberSchema),
});

const inRepository = {
  repository_id: z.string().min(1).max(128).optional().meta({
    description:
      "The repository the call is about. Left out, the session's own.",
  }),
};

export const openPullRequestRequestSchema = z
  .object({
    ...inRepository,
    head: z.string().min(1).max(255).meta({
      description: "The branch the session pushed, by short name.",
    }),
    ...pullRequestContentShape,
    base: z.string().min(1).max(255).optional().meta({
      description:
        "The branch to merge into, by short name. Left out, the branch registered for the repository, or the open pull request's own.",
    }),
  })
  .strict()
  .superRefine(checkContent);

export const PULL_REQUEST_STATE_VALUES = ["open", "closed"] as const;
export const pullRequestStateSchema = z.enum(PULL_REQUEST_STATE_VALUES);

// What the session's agent may change on a pull request it opened: the
// platform's tail stays in the body either way. Structured fields replace the
// whole body (a field left out is empty); a title alone leaves the body.
export const updatePullRequestRequestSchema = z
  .object({
    ...inRepository,
    ...pullRequestContentShape,
    state: pullRequestStateSchema.optional().meta({
      description: "`closed` closes it without merging, `open` opens it again.",
    }),
  })
  .strict()
  .superRefine(checkContent)
  .refine(
    (value) =>
      value.title !== undefined ||
      value.body !== undefined ||
      value.state !== undefined ||
      hasStructuredFields(value),
    { message: "Give a title, a body, structured fields, a state or a mix" },
  );

/**
 * Which pull request a close or a merge is of, as the person deciding is shown
 * it: part of what an approval is given for, and compared by the server with
 * GitHub's own before it writes.
 */
const shownPullRequest = {
  title: z.string().trim().min(1).max(PULL_REQUEST_TITLE_REQUEST_MAX),
  opened_by: z.string().trim().min(1).max(100),
};

/** Closing a pull request the session did not open. */
export const closeOtherPullRequestRequestSchema = z
  .object({
    ...inRepository,
    number: pullRequestNumberSchema,
    ...shownPullRequest,
  })
  .strict();
export type CloseOtherPullRequestRequest = z.infer<
  typeof closeOtherPullRequestRequestSchema
>;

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

export const mergePullRequestRequestSchema = z
  .object({
    ...inRepository,
    ...shownPullRequest,
    commit_sha: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .meta({
        description: "The head commit whose checks and changes were looked at.",
      }),
    method: pullRequestMergeMethodSchema.optional().meta({
      description:
        "Left out, squash, or what the repository allows when squash is off.",
    }),
  })
  .strict();
export type MergePullRequestRequest = z.infer<
  typeof mergePullRequestRequestSchema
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

export const PULL_REQUEST_COMMENT_MARKER_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const commentPullRequestRequestSchema = z
  .object({
    ...inRepository,
    body: z.string().trim().min(1).max(PULL_REQUEST_TEXT_REQUEST_MAX),
    marker: z
      .string()
      .regex(PULL_REQUEST_COMMENT_MARKER_PATTERN)
      .optional()
      .meta({
        description:
          "The comment the session posted with the same marker is edited, and no second one posted. Left out, every call posts a comment of its own.",
      }),
    in_reply_to: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .meta({
        description:
          "The id of a review's comment on a line: the comment is posted as an answer in its thread. Not with `marker`.",
      }),
  })
  .strict()
  .refine(
    (value) => value.in_reply_to === undefined || value.marker === undefined,
    { path: ["marker"], message: "An answer to a comment takes no marker" },
  );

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
  // Merging: GitHub will not merge it now (checks, reviews, conflicts, draft).
  "merge_blocked",
  "pull_request_closed",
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
] as const;

/**
 * `result` of an `open_pull_request`, `update_pull_request`,
 * `comment_pull_request` or `merge_pull_request` receipt, and of the
 * `close_pull_request` that an admin's close and the close of one the session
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
export type OpenPullRequestRequest = z.infer<
  typeof openPullRequestRequestSchema
>;
export type UpdatePullRequestRequest = z.infer<
  typeof updatePullRequestRequestSchema
>;
export type UpdatePullRequestResponse = z.infer<
  typeof updatePullRequestResponseSchema
>;
export type CommentPullRequestRequest = z.infer<
  typeof commentPullRequestRequestSchema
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
