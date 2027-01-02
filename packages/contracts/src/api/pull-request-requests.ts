import { z } from "zod";

import { pullRequestNumberSchema } from "../github/github-repository.ts";
import { sessionIdParamsSchema } from "../shared/index.ts";
import {
  pullRequestMergeMethodSchema,
  pullRequestStateSchema,
} from "./pull-request.ts";

// What a session's agent sends of a pull request. Apart from pull-request.ts
// so a browser that only reads answers does not download these.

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

// What the session's agent may change on a pull request it opened: the
// platform's tail stays in the body either way. Structured fields are written
// anew each in its own section (a field left out stays as it is, an empty one
// is taken out); `body` replaces the whole.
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

export type OpenPullRequestRequest = z.infer<
  typeof openPullRequestRequestSchema
>;
export type UpdatePullRequestRequest = z.infer<
  typeof updatePullRequestRequestSchema
>;
export type CommentPullRequestRequest = z.infer<
  typeof commentPullRequestRequestSchema
>;
