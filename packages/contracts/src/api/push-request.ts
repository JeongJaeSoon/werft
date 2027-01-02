import { z } from "zod";
import { deciderKeySchema } from "../access-control/api-keys.ts";
import { receiptActorSchema } from "../access-control/authorization.ts";
import { GITHUB_POLICY_SOURCE_VALUES } from "../agents/agents.ts";
import { githubRefusalSchema } from "../github/github-settings.ts";
import { agentReleaseIdSchema, revisionSchema } from "../shared/index.ts";
import { githubPolicyReceiptFieldsSchema } from "./receipt.ts";

/*
 * What `push` receipts say, and the values the rows of the push requests of
 * an earlier version hold. Nothing makes a push request any more: a session
 * pushes with its own `git push` (session-push.ts).
 */

export const PUSH_REQUEST_STATE_VALUES = [
  "requested",
  "approved",
  "rejected",
  "pushing",
  "pushed",
  "failed",
] as const;
export type PushRequestState = (typeof PUSH_REQUEST_STATE_VALUES)[number];

/** The states of a request that has not ended. */
export const OPEN_PUSH_REQUEST_STATES = [
  "requested",
  "approved",
  "pushing",
] as const satisfies readonly PushRequestState[];

export const PUSH_REQUEST_ORIGIN_VALUES = ["direct", "intent"] as const;
export const PUSH_REQUEST_FLOW_VALUES = ["legacy", "actions"] as const;

/** The pull request a push request booked, by how far it got. */
export const PULL_REQUEST_STAGE_VALUES = [
  "due",
  "opening",
  "opened",
  "closed_unrecorded",
  "uncertain",
  "failed",
  "cancelled",
] as const;

/** A push asked for inside a turn, before it became a push request. */
export const PUSH_INTENT_STATUS_VALUES = [
  "deferred",
  "pinned",
  "requested",
  "failed",
  "cancelled",
] as const;

/** Intents that have not ended nor become a request. */
export const WAITING_PUSH_INTENT_STATUSES = [
  "deferred",
  "pinned",
] as const satisfies readonly (typeof PUSH_INTENT_STATUS_VALUES)[number][];

/** Codes an intent ended with. */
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
export type PushIntentRefusal = (typeof PUSH_INTENT_REFUSAL_VALUES)[number];

/** What approved a push request: a person's decision, or the policy on its own. */
export const PUSH_APPROVAL_BASIS_VALUES = ["human", "policy"] as const;

export const pushRequestIdSchema = z.uuid();
export const gitCommitShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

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

// A `resolve_push` receipt's action: a policy's approval, or a person's
// decision recorded before push approval was retired.
export const PUSH_DECISION_VALUES = ["approve", "reject"] as const;
export const pushDecisionSchema = z.enum(PUSH_DECISION_VALUES);

/** Why a push was refused, as its receipt says. */
export const PUSH_REFUSAL_VALUES = [
  "session_stopped",
  "no_repository",
  // A ref that is neither a branch nor a tag.
  "target_refused",
  "non_fast_forward",
  // A tag of a file or a folder, or a branch that would hold a tag.
  "not_a_commit",
  "no_push_credential",
  // It broke off on the way: nothing says the remote turned it down.
  "push_failed",
  // The remote itself turned the push down (archived, a branch rule, no
  // write permission).
  "remote_rejected",
  // The GitHub gate refused the push's token; `reason_code` says why.
  "github_refused",
  // A repository other than the session's that its release does not list.
  "repository_not_allowed",
  // The commit shares no history with the remote's default branch nor with
  // what the ref held: most likely another repository's content.
  "unrelated_history",
  // An added line holds the address of the installation's own package
  // registry route (a lockfile the session rewrote); `files` names them.
  "internal_registry_address",
  // A commit to be pushed holds a secret or a file sessions may not read;
  // `files` says where, never the value.
  "secret_found",
  // The commits to be pushed could not be checked for secrets.
  "secret_check_unfinished",
  // It changes, on the default branch, a file that sets what the secret check
  // looks for; `files` names them. A person merges those on GitHub.
  "scan_settings_changed",
] as const;
export type PushRefusal = (typeof PUSH_REFUSAL_VALUES)[number];

/** Only in receipts an earlier version wrote. */
export const RETIRED_PUSH_REFUSAL_VALUES = [
  "default_branch",
  // `mismatches` names the commits.
  "attribution_mismatch",
  "missing_scope",
  "unverified_principal",
  "not_found",
  "no_checkpoint",
  "checkpoint_unavailable",
  "request_open",
  "already_resolved",
  "already_decided",
  "checkpoint_moved",
  "commit_mismatch",
  "catalog_changed",
  "lease_expired",
  "github_settings_unsupported",
  "uncommitted_changes",
  "self_approval",
  "approval_required",
  // It waited for a person's approval when an update ended it unsent.
  "push_approval_removed",
  "pinned_source_invalid",
  "preview_role",
  // An update ended it before it was sent.
  "server_updated",
] as const;
export type RetiredPushRefusal = (typeof RETIRED_PUSH_REFUSAL_VALUES)[number];
export const pushRefusalSchema = z.enum([
  ...PUSH_REFUSAL_VALUES,
  ...RETIRED_PUSH_REFUSAL_VALUES,
  // Asked for in a turn, and ended before it became a push request.
  ...PUSH_INTENT_REFUSAL_VALUES,
]);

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
 * `result` of a `push` receipt, or of a `request_push` or `resolve_push` one
 * an earlier version wrote. Fields the refused attempt never learned (a scope
 * refusal reads no row) are null.
 */
export const pushReceiptResultSchema = z.object({
  // Null for a session's own `git push`.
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
  // A session's own `git push` only: in whose name it went.
  identity: z.literal("github_app").optional(),
  // Its actor pushed nothing: they looked at GitHub and said how it ended.
  said_by_person: z.literal(true).optional(),
  // `attribution_mismatch` only: the commits that fail the check.
  mismatches: z
    .array(attributionMismatchSchema)
    .max(MAX_ATTRIBUTION_MISMATCHES)
    .optional(),
  // `internal_registry_address`, `scan_settings_changed`: the files, by path,
  // never their lines.
  // `secret_found`: `<path>:<line> (<rule>, commit <id>)`, never the value.
  files: z.array(z.string()).max(MAX_PUSH_REFUSAL_FILES).optional(),
  // A `resolve_push` receipt only: the API key that decided, or null for a
  // person or the policy.
  decider_key: deciderKeySchema.nullable().optional(),
  // A turn a routine's run asked for: the routine and the run. Ids only; a
  // screen finds the name.
  routine_id: z.uuid().optional(),
  routine_run_id: z.uuid().optional(),
  ...githubPolicyReceiptFieldsSchema.shape,
});

export type PushDecider = z.infer<typeof pushDeciderSchema>;
export type AttributionMismatchDetail = z.infer<
  typeof attributionMismatchSchema
>;
export type PushReasonCode = z.infer<typeof pushReasonCodeSchema>;
export type PushReceiptResult = z.infer<typeof pushReceiptResultSchema>;
