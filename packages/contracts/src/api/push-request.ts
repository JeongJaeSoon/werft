import { z } from "zod";
import { deciderKeySchema } from "../access-control/api-keys.ts";
import { receiptActorSchema } from "../access-control/authorization.ts";
import { GITHUB_POLICY_SOURCE_VALUES } from "../agents/agents.ts";
import { githubRefusalSchema } from "../github/github-settings.ts";
import {
  agentReleaseIdSchema,
  receiptIdSchema,
  revisionSchema,
  sessionIdParamsSchema,
  sessionIdSchema,
  timestampSchema,
  withFormerNames,
} from "../shared/index.ts";
import { githubPolicyReceiptFieldsSchema } from "./receipt.ts";

// requested → approved | rejected is a human decision; approved → pushing →
// pushed | failed is the platform's push. Only a policy's approval the agent's
// settings no longer give goes back to `requested`, before it is pushed.
export const PUSH_REQUEST_STATE_VALUES = [
  "requested",
  "approved",
  "rejected",
  "pushing",
  "pushed",
  "failed",
] as const;
export const pushRequestStateSchema = z.enum(PUSH_REQUEST_STATE_VALUES);

/** States that keep a session from opening another request. */
export const OPEN_PUSH_REQUEST_STATES = [
  "requested",
  "approved",
  "pushing",
] as const satisfies readonly PushRequestState[];

/**
 * Where a push request came from: `direct` is a REST call or the legacy MCP
 * path (it pins the session's latest checkpoint); `intent` is made by the
 * intent runner from a revision a finished turn pinned.
 */
export const PUSH_REQUEST_ORIGIN_VALUES = ["direct", "intent"] as const;
export const pushRequestOriginSchema = z.enum(PUSH_REQUEST_ORIGIN_VALUES);
export type PushRequestOrigin = z.infer<typeof pushRequestOriginSchema>;

/**
 * The flow a request was made under, fixed at creation. Only `legacy` rows
 * get the Slack follow-up turn; the install setting never decides it later.
 */
export const PUSH_REQUEST_FLOW_VALUES = ["legacy", "actions"] as const;
export const pushRequestFlowSchema = z.enum(PUSH_REQUEST_FLOW_VALUES);
export type PushRequestFlow = z.infer<typeof pushRequestFlowSchema>;

/**
 * The pull-request stage of a push request that carries a pull request
 * intent. Null while there is none. The values are written by the PR drain;
 * this layer only reads `due` and `opening` to keep a later push for the
 * same target waiting.
 */
export const PULL_REQUEST_STAGE_VALUES = [
  "due",
  "opening",
  "opened",
  "closed_unrecorded",
  "uncertain",
  "failed",
  "cancelled",
] as const;
export const pullRequestStageSchema = z.enum(PULL_REQUEST_STAGE_VALUES);
export type PullRequestStage = z.infer<typeof pullRequestStageSchema>;

/** Stages that keep another push to the same target from being made. */
export const OPEN_PULL_REQUEST_STAGES = [
  "due",
  "opening",
] as const satisfies readonly PullRequestStage[];

/**
 * deferred: asked for inside a running turn, waiting for the turn to end.
 * pinned: the turn ended with a checkpoint; the revision is kept for it.
 * requested: the push request exists (its own state says what happens next).
 * failed / cancelled: ended without a push request, `refusal_code` says why.
 */
export const PUSH_INTENT_STATUS_VALUES = [
  "deferred",
  "pinned",
  "requested",
  "failed",
  "cancelled",
] as const;
export const pushIntentStatusSchema = z.enum(PUSH_INTENT_STATUS_VALUES);

/** Intents still waiting on their turn. */
export const WAITING_PUSH_INTENT_STATUSES = [
  "deferred",
  "pinned",
] as const satisfies readonly (typeof PUSH_INTENT_STATUS_VALUES)[number][];

/** Codes an intent ends with; the runner and finalize are the only writers. */
export const PUSH_INTENT_REFUSAL_VALUES = [
  "turn_ended_without_checkpoint",
  "turn_finalized_without_pin",
  "superseded_by_turn",
  "session_closed",
  "rejected_before",
  "request_open",
  "github_disabled",
  "over_workspace_ceiling",
  "repository_not_allowed",
  "checkpoint_unavailable",
  "source_missing",
  "attribution_mismatch",
  "uncommitted_changes",
  "pinned_source_invalid",
] as const;
export const pushIntentRefusalSchema = z.enum(PUSH_INTENT_REFUSAL_VALUES);
export type PushIntentRefusal = z.infer<typeof pushIntentRefusalSchema>;

/** What the web and `listPushRequests` show of an intent. */
export const pushIntentSchema = z.object({
  id: z.uuid(),
  session_id: sessionIdSchema,
  repository_id: z.string().min(1),
  target_branch: z.string().min(1),
  status: pushIntentStatusSchema,
  refusal_code: pushIntentRefusalSchema.nullable(),
  push_request_id: z.uuid().nullable(),
  // The local branch the push carries; null is the snapshot of the turn end.
  source_ref: z.string().nullable().default(null),
  created_at: timestampSchema,
});
export type PushIntent = z.infer<typeof pushIntentSchema>;

/**
 * A local branch of the session's workspace, by short name (`guard-docs`, not
 * `refs/heads/guard-docs`): the source a push carries. A subset of what git
 * accepts, within what a checkpoint records (200 characters).
 */
export const sourceRefSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
  .refine(
    (name) =>
      !name.includes("..") &&
      !name.includes("//") &&
      !name.includes("/.") &&
      !name.endsWith("/") &&
      !name.endsWith(".") &&
      !name.endsWith(".lock") &&
      !name.includes(".lock/"),
    { message: "not a branch name git accepts" },
  );

export const PUSH_BRANCH_PREFIX = "agent/";

/** What a push request may add to its session's branch name. */
export const PUSH_BRANCH_SUFFIX_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * The branch a session's result is pushed to: `agent/<session-id>`, or
 * `agent/<session-id>-<suffix>`. Joined with `-`, not `/`: git cannot keep
 * `agent/<id>` and `agent/<id>/x` in one repository.
 */
export function pushBranchFor(sessionId: string, suffix?: string): string {
  const base = `${PUSH_BRANCH_PREFIX}${sessionId.toLowerCase()}`;
  return suffix === undefined ? base : `${base}-${suffix}`;
}

/** Whether `branch` is one `pushBranchFor` makes for this session. */
export function isSessionPushBranch(
  sessionId: string,
  branch: string,
): boolean {
  const base = pushBranchFor(sessionId);
  if (branch === base) return true;
  return (
    branch.startsWith(`${base}-`) &&
    PUSH_BRANCH_SUFFIX_PATTERN.test(branch.slice(base.length + 1))
  );
}

/**
 * Catalog ids an additional repository may have: each becomes a git remote
 * name in the workspace and one path segment of the egress route.
 */
export const ADDITIONAL_REPOSITORY_ID_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function additionalRepositoryIdUsable(id: string): boolean {
  return (
    ADDITIONAL_REPOSITORY_ID_PATTERN.test(id) &&
    id !== "origin" &&
    !id.endsWith(".lock") &&
    !id.includes("..")
  );
}

export const pushRequestIdSchema = z.uuid();
export const gitCommitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

export const pushRequestParamsSchema = sessionIdParamsSchema.extend({
  push_request_id: pushRequestIdSchema,
});

/** What approved a push: a person's decision, or the policy on its own. */
export const PUSH_APPROVAL_BASIS_VALUES = ["human", "policy"] as const;

/**
 * Who decided a push: a person or key, or the policy of a release that
 * pushes without a person's approval. Under the agent's settings the release
 * is only the one the session runs; `agent_settings_revision` names the
 * settings that decided. Absent on deciders written before them. The release
 * is null in an answer to someone who is not told of its agent.
 */
const policyDeciderSchema = z
  .object({
    kind: z.literal("policy"),
    agent_release_id: agentReleaseIdSchema.nullable(),
    policy_source: z.enum(GITHUB_POLICY_SOURCE_VALUES).optional(),
    agent_settings_revision: z.number().int().nullable().optional(),
  })
  .strict();

export const pushDeciderSchema = z.union([
  receiptActorSchema,
  policyDeciderSchema,
]);

// Stored under the name it was first given, which receipts keep; a push
// request's answer says it under the present one too.
const answeredPushDeciderSchema = z.union([
  receiptActorSchema,
  policyDeciderSchema
    .extend({
      agent_settings_id: agentReleaseIdSchema.nullable().optional(),
      agent_release_id: agentReleaseIdSchema.nullable().meta({
        deprecated: true,
        description:
          "Deprecated: the same value as `agent_settings_id`. Removed in the next release.",
      }),
    })
    .overwrite(withFormerNames({ agent_release_id: "agent_settings_id" })),
]);

export const pushRequestSchema = z.object({
  id: pushRequestIdSchema,
  session_id: sessionIdSchema,
  repository_id: z.string().min(1),
  checkpoint_revision: revisionSchema,
  git_commit: gitCommitShaSchema,
  target_branch: z.string().min(1),
  state: pushRequestStateSchema,
  requested_by: receiptActorSchema,
  requested_at: timestampSchema,
  resolved_by: answeredPushDeciderSchema.nullable(),
  resolved_at: timestampSchema.nullable(),
  resolution_reason: z.string().nullable(),
  request_receipt_id: receiptIdSchema,
  resolution_receipt_id: receiptIdSchema.nullable(),
  // Set once the platform's push ended, pushed or failed; its receipt says
  // where the commit went or why it did not.
  finished_at: timestampSchema.nullable(),
  push_receipt_id: receiptIdSchema.nullable(),
  // A server from before intents sends none: that is a direct request.
  origin: pushRequestOriginSchema.default("direct"),
  flow: pushRequestFlowSchema.default("legacy"),
  // Why a `failed` push did not go, or a request ended unpushed (a platform
  // code such as `non_fast_forward`); null otherwise, and from a server that
  // predates it.
  push_error: z.string().nullable().default(null),
  // Where the pull request step stands; null when none was asked for.
  pr_state: pullRequestStageSchema.nullable().default(null),
  // Why the step ended without a pull request, or what it last failed at
  // (a platform code such as `head_moved`); null while there is none.
  pr_error: z.string().nullable().default(null),
  // The recorded pull request, once there is one.
  pr_number: z.number().int().positive().nullable().default(null),
  pr_url: z.string().nullable().default(null),
});

export const createPushRequestRequestSchema = z
  .object({
    // Omitted: the session's own repository.
    repository_id: z.string().min(1).max(128).optional(),
    // Omitted: `agent/<session-id>`; else `agent/<session-id>-<branch>`.
    branch: z.string().regex(PUSH_BRANCH_SUFFIX_PATTERN).optional(),
    // The saved revision to push. Omitted: the latest committed one. Named,
    // the request is refused as `checkpoint_moved` if a newer one was saved.
    // Either way the session's work after that revision may not be in it.
    checkpoint_revision: revisionSchema.optional(),
  })
  .strict();

// A `resolve_push` receipt's action: a policy's approval, or a person's
// decision recorded before push approval was retired.
export const PUSH_DECISION_VALUES = ["approve", "reject"] as const;
export const pushDecisionSchema = z.enum(PUSH_DECISION_VALUES);

export const listPushRequestsResponseSchema = z.object({
  items: z.array(pushRequestSchema),
  // Pushes a turn asked for that have no request yet, or ended without one.
  intents: z.array(pushIntentSchema).default([]),
});

// Why a push operation was refused, as its receipt and error details say.
export const PUSH_REFUSAL_VALUES = [
  "missing_scope",
  "unverified_principal",
  "not_found",
  "session_stopped",
  "no_repository",
  "no_checkpoint",
  "checkpoint_unavailable",
  "request_open",
  "already_resolved",
  // `already_resolved` in receipts written before the rename.
  "already_decided",
  "checkpoint_moved",
  "commit_mismatch",
  "catalog_changed",
  "target_refused",
  "default_branch",
  "non_fast_forward",
  "no_push_credential",
  "lease_expired",
  // It broke off on the way: nothing says the remote turned it down.
  "push_failed",
  // The remote itself turned the push down (archived, a branch rule, no
  // write permission).
  "remote_rejected",
  "github_settings_unsupported",
  // The GitHub gate refused the push's token; `reason_code` says why.
  "github_refused",
  // A repository other than the session's that its release does not list.
  "repository_not_allowed",
  // A new branch whose commit shares no history with the remote's default
  // branch: most likely another repository's content.
  "unrelated_history",
  // A commit the session made lacks the author, committer, co-author or
  // Agent-Session line the platform issued; `mismatches` names them.
  "attribution_mismatch",
  // The pinned checkpoint commit is the platform's snapshot of tracked files
  // the agent left uncommitted, not a commit of the session's.
  "uncommitted_changes",
  // The deciding key is the key that started the session.
  "self_approval",
  // A policy's approval the agent's settings no longer gave, which sent the
  // request back to a person. In receipts written before push approval was
  // retired.
  "approval_required",
  // A request that waited for a person's approval, closed unpushed once no
  // person decides a push.
  "push_approval_removed",
  // A request made from a pinned revision whose checkpoint no longer verifies
  // for this session, or whose commit is not the request's.
  "pinned_source_invalid",
  // A preview session's push, decided by someone who is not a person signed
  // in to the console who still manages its agent.
  "preview_role",
  // An added line holds the address of the installation's own package
  // registry route (a lockfile the session rewrote); `files` names them.
  "internal_registry_address",
  // A commit to be pushed holds a secret or a file sessions may not read;
  // `files` says where, never the value.
  "secret_found",
  // The commits to be pushed could not be checked for secrets.
  "secret_check_unfinished",
] as const;
export const pushRefusalSchema = z.enum(PUSH_REFUSAL_VALUES);

/**
 * GitHub refused a push that changes `.github/workflows/`, and which side
 * lacks `workflows`: the token did not ask for it, because the agent's GitHub
 * settings have it off (`workflows_off`), the workspace ceiling does
 * (`workflows_ceiling_off`) or both do (`workflows_both_off`); it asked
 * and the App does not hold the permission (`workflows_permission_missing`);
 * or the push did not go by an App token, so which cannot be told
 * (`workflows_refused`).
 */
export const WORKFLOWS_PUSH_REASON_VALUES = [
  "workflows_off",
  "workflows_ceiling_off",
  "workflows_both_off",
  "workflows_permission_missing",
  "workflows_refused",
] as const;
export type WorkflowsPushReason = (typeof WORKFLOWS_PUSH_REASON_VALUES)[number];

/** Why, more narrowly: the gate's refusal, or one of the workflow reasons. */
export const pushReasonCodeSchema = z.union([
  githubRefusalSchema,
  z.enum(WORKFLOWS_PUSH_REASON_VALUES),
]);

/** One commit whose attribution is wrong, and which parts are. */
export const attributionMismatchSchema = z.object({
  commit: gitCommitShaSchema,
  problems: z.array(
    z.enum([
      "author",
      "committer",
      "co_author",
      "engine_co_author",
      "agent_session",
    ]),
  ),
});
/** A refusal lists at most this many; the first are the oldest. */
export const MAX_ATTRIBUTION_MISMATCHES = 20;
/** The most places a refusal names in `files`. */
export const MAX_PUSH_REFUSAL_FILES = 20;

/**
 * `result` of a `request_push`, `resolve_push` or `push` receipt. Fields the
 * refused attempt never learned (a scope refusal reads no row) are null.
 */
export const pushReceiptResultSchema = z.object({
  push_request_id: pushRequestIdSchema.nullable(),
  action: pushDecisionSchema.nullable().optional(),
  // `action` in receipts written before the rename.
  decision: pushDecisionSchema.nullable().optional(),
  verdict: z.enum(["allow", "refuse"]),
  refusal: pushRefusalSchema.nullable(),
  repository_id: z.string().nullable(),
  checkpoint_revision: revisionSchema.nullable(),
  git_commit: gitCommitShaSchema.nullable(),
  target_branch: z.string().nullable(),
  // A `push` receipt only: where the commit went, what the ref held before,
  // and who approved it.
  remote_url: z.string().nullable().optional(),
  remote_ref: z.string().nullable().optional(),
  previous_commit: gitCommitShaSchema.nullable().optional(),
  approved_by: pushDeciderSchema.nullable().optional(),
  reason_code: pushReasonCodeSchema.nullable().optional(),
  // A session's own `git push` only, which has no push request: in whose name
  // it went.
  identity: z.literal("github_app").optional(),
  // `attribution_mismatch` only: the commits that fail the check.
  mismatches: z
    .array(attributionMismatchSchema)
    .max(MAX_ATTRIBUTION_MISMATCHES)
    .optional(),
  // `internal_registry_address`: the files, by path, never their lines.
  // `secret_found`: `<path>:<line> (<rule>, commit <id>)`, never the value.
  files: z.array(z.string()).max(MAX_PUSH_REFUSAL_FILES).optional(),
  // A `resolve_push` receipt only: the API key that decided, or null for a
  // person or the policy.
  decider_key: deciderKeySchema.nullable().optional(),
  // A `request_push` receipt of a turn a routine's run asked for: the routine
  // and the run. Ids only; a screen finds the name.
  routine_id: z.uuid().optional(),
  routine_run_id: z.uuid().optional(),
  ...githubPolicyReceiptFieldsSchema.shape,
});

export type PushRequestState = (typeof PUSH_REQUEST_STATE_VALUES)[number];
export type PushRequest = z.infer<typeof pushRequestSchema>;
export type PushDecision = z.infer<typeof pushDecisionSchema>;
export type PushDecider = z.infer<typeof pushDeciderSchema>;
export type CreatePushRequestRequest = z.infer<
  typeof createPushRequestRequestSchema
>;
export type ListPushRequestsResponse = z.infer<
  typeof listPushRequestsResponseSchema
>;
export type PushRefusal = z.infer<typeof pushRefusalSchema>;
export type AttributionMismatchDetail = z.infer<
  typeof attributionMismatchSchema
>;
export type PushReasonCode = z.infer<typeof pushReasonCodeSchema>;
export type PushReceiptResult = z.infer<typeof pushReceiptResultSchema>;
