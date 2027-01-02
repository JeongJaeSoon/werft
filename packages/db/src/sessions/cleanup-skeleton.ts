import {
  BEFORE_INPUT_TURN_REASONS,
  EGRESS_TURN_STOPPED_REASON,
  TURN_AGENT_DELETED_REASON,
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_REQUEST_DENIED_REASON,
  TURN_REQUESTER_DISABLED_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_STALLED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_TAKEN_ALONG_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  TURN_WORKER_DRAINED_REASON,
  TURN_WORKER_GONE_REASON,
  TURN_WORKER_OWNERSHIP_LOST_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import {
  INCOMPATIBLE_CHECKPOINT_REASON,
  RUNTIME_RETIRED_REASON,
  WORKER_OUTDATED_REASON,
} from "./restore-failures.ts";
import { START_FRESH_REASON } from "./status-sets.ts";
import {
  OWN_INPUT_STOPPED_REASON,
  WAIT_TURNED_OFF_REASON,
} from "./stop-control.ts";

/**
 * A column of a row the purge leaves as a skeleton: kept as it is, or
 * emptied to the SQL value given. Emptied is what a person or the model
 * wrote, where it came from, its trace, and settings and pointers to what
 * the purge deletes; kept is state, times, ids, counts and cost. A reason
 * column is emptied `unless` it holds a code the platform writes there, or
 * nothing: what else lands in it is words a worker, the engine or an
 * operator wrote. A column goes here when it is added to its table.
 */
type Left =
  | "keep"
  | { readonly emptied: string; readonly unless?: readonly string[] };

const NULLED = { emptied: "NULL" } as const;

/**
 * The codes a turn ends with: the platform's, a worker's, and the engine's
 * result subtype or terminal reason, which a worker passes on as it is.
 */
const TURN_REASON_CODES: readonly string[] = [
  TURN_BUDGET_EXCEEDED_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  TURN_STALLED_REASON,
  TURN_WORKER_OWNERSHIP_LOST_REASON,
  TURN_WORKER_GONE_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_AGENT_DELETED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_REQUESTER_DISABLED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  ...BEFORE_INPUT_TURN_REASONS,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_WORKER_DRAINED_REASON,
  EGRESS_TURN_STOPPED_REASON,
  START_FRESH_REASON,
  "closed",
  "terminated",
  "stop_requested",
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_REQUEST_DENIED_REASON,
  TURN_TAKEN_ALONG_REASON,
  OWN_INPUT_STOPPED_REASON,
  WAIT_TURNED_OFF_REASON,
  "execution_gone",
  "operator_abandoned",
  "operator_confirmed",
  "launch_failed",
  "catalog_mismatch",
  "variables_refused",
  // The worker's.
  "error",
  "turn_timeout",
  "interrupt_unanswered",
  "interrupt_checkpoint_unavailable",
  "input_already_consumed",
  "workspace_quota_interrupt_unanswered",
  "tool_call_limit_interrupt_unanswered",
  "turn_stalled_interrupt_unanswered",
  "storage_unavailable_interrupt_unanswered",
  // The Claude Agent SDK's.
  "unknown",
  "error_during_execution",
  "error_max_turns",
  "error_max_budget_usd",
  "error_max_structured_output_retries",
  "blocking_limit",
  "rapid_refill_breaker",
  "prompt_too_long",
  "image_error",
  "model_error",
  "api_error",
  "malformed_tool_use_exhausted",
  "aborted_streaming",
  "aborted_tools",
  "stop_hook_prevented",
  "hook_stopped",
  "tool_deferred",
  "max_turns",
  "background_requested",
  "completed",
  "budget_exhausted",
  "structured_output_retry_exhausted",
  "tool_deferred_unavailable",
  "turn_setup_failed",
];

/** The codes a session's startup fails with; a worker's reason is its words. */
const RESTORE_FAILURE_CODES: readonly string[] = [
  INCOMPATIBLE_CHECKPOINT_REASON,
  RUNTIME_RETIRED_REASON,
  WORKER_OUTDATED_REASON,
  "execution_gone",
];

/**
 * The sessions row of a purged session. Its repository columns stay as they
 * are (sessions_repository_mode_check), and the four spec columns go
 * together (sessions_spec_check).
 */
export const SESSION_SKELETON = {
  id: "keep",
  claude_session_id: NULLED,
  owner_id: "keep",
  title: NULLED,
  title_source: "keep",
  title_renamed_at: "keep",
  repository_mode: "keep",
  repo_url: "keep",
  branch: "keep",
  status: "keep",
  admission_state: "keep",
  revision: "keep",
  lease_epoch: "keep",
  execution_generation: "keep",
  auth_revision: "keep",
  execution_id: "keep",
  model: "keep",
  unmetered: "keep",
  repository_id: "keep",
  attached_repository_ids: "keep",
  checkpoint_revision: NULLED,
  checkpoint_committed_at: NULLED,
  first_worker_image: "keep",
  runtime_engine: "keep",
  runtime_sdk_version: "keep",
  runtime_cli_version: "keep",
  runtime_profile_sha256: "keep",
  checkpoint_pending_reason: NULLED,
  checkpoint_pending_cause: NULLED,
  checkpoint_pending_attempt_id: NULLED,
  checkpoint_fallback_revision: NULLED,
  checkpoint_restore_attempt_id: NULLED,
  context_reset_turn_sequence: NULLED,
  context_reset_checkpoint_revision: NULLED,
  unsaved_turn_sequence: NULLED,
  unsaved_told_at: NULLED,
  context_restart_requested_at: NULLED,
  workspace_restore_revision: NULLED,
  last_transcript_persisted_at: "keep",
  workspace_reclaim_id: "keep",
  workspace_reclaim_workspace_id: "keep",
  workspace_reclaim_claimed_at: "keep",
  workspace_reclaimed_at: "keep",
  workspace_stamp: NULLED,
  workspace_away_attempt_id: NULLED,
  workspace_retained_until: "keep",
  dormant_since: "keep",
  checkpoint_collection_settled_at: "keep",
  // Where the session came from, not what it holds.
  forked_from_session_id: "keep",
  forked_from_revision: "keep",
  handed_by_agent_id: "keep",
  handed_from_session_id: "keep",
  handed_share_scope: "keep",
  pod_id: "keep",
  pinned: "keep",
  last_turn_at: "keep",
  created_at: "keep",
  updated_at: "keep",
  workspace_id: "keep",
  created_by_user_id: "keep",
  created_by_api_key_id: "keep",
  channel: "keep",
  parent_conversation_id: "keep",
  takeover_required_at: "keep",
  agent_release_id: "keep",
  preview: "keep",
  closed_to_guests: "keep",
  told_channel_ids: NULLED,
  found_by_search: NULLED,
  stays_private: "keep",
  runtime_spec: NULLED,
  spec_source: NULLED,
  spec_source_digest: NULLED,
  spec_digest: NULLED,
  platform_prompt: NULLED,
  cost_usd: "keep",
  provider_tokens: "keep",
  token_pause_base: "keep",
  input_announced: "keep",
  execution_revoked_at: "keep",
  // Set with its time (sessions_execution_revoked_check), and always an
  // operator's or an owner's own words.
  execution_revoked_reason: { emptied: "''", unless: [] },
  execution_revoked_by: "keep",
  // An owner's words with the time of their stop; a purged session is closed,
  // so nothing is left for it to refuse.
  admin_stop: NULLED,
  source_deleted_at: "keep",
  restore_attempt_id: "keep",
  restore_failure_count: "keep",
  restore_retry_at: "keep",
  restore_failure_reason: { emptied: "NULL", unless: RESTORE_FAILURE_CODES },
  restore_success_count: "keep",
  worker_wait_since: "keep",
  partition: "keep",
  pause_reason: "keep",
  paused_at: "keep",
  rested_at: "keep",
  recovery_since: "keep",
  permission_wait_override: NULLED,
  github_policy_source: "keep",
  usage_basis: "keep",
  usage_team_id: "keep",
  requester_kind: "keep",
  requester_id: "keep",
  caller_limit: NULLED,
  caller_limit_digest: NULLED,
  github_policy_start: NULLED,
  mcp_start: NULLED,
  workspace_mcp_start: NULLED,
  engine_settings_start: NULLED,
  extensions: NULLED,
  legacy_runtime_configs: NULLED,
  release_unapplied_id: NULLED,
  release_unapplied_reason: NULLED,
  personal_subjects: "keep",
  task_request: NULLED,
  task_interpretation: NULLED,
  // Its rules, no text: what says the session was a task.
  task_closing: "keep",
  task_closed_reason: "keep",
  task_closed_at: "keep",
  closed_unfinished: "keep",
} as const satisfies Record<string, Left>;

/**
 * A turn of a purged session. Its result keeps the cost the engine reported
 * and nothing else, which is what tells usage the turn's cost was reported.
 */
export const TURN_SKELETON = {
  id: "keep",
  session_id: "keep",
  sequence: "keep",
  message: { emptied: "''" },
  own_message_length: NULLED,
  status: "keep",
  started_at: "keep",
  ended_at: "keep",
  result_json: {
    emptied:
      "CASE WHEN (result_json ->> 'cost_usd') IS NOT NULL THEN jsonb_build_object('cost_usd', result_json -> 'cost_usd') END",
  },
  attempt_id: "keep",
  delivery_started_at: "keep",
  terminal_reason: { emptied: "NULL", unless: TURN_REASON_CODES },
  error_code: "keep",
  outcome_unknown: "keep",
  created_at: "keep",
  actor_id: "keep",
  channel: "keep",
  slack_message: NULLED,
  trace_context: NULLED,
  time_zone: NULLED,
  usage_basis: "keep",
  usage_team_id: "keep",
  requester_kind: "keep",
  requester_id: "keep",
  requester_auth: NULLED,
  // That one who called for it was not known, and not who.
  caller_unknown: "keep",
  caller_channel: NULLED,
  caller_limit_digest: NULLED,
  // A turn that had sources still says so: a set that names none and holds
  // more than it lists, so nothing goes on as if it had none.
  sources: {
    emptied:
      "CASE WHEN sources IS NOT NULL THEN jsonb_build_object('direct', '[]'::jsonb, 'inherited', '[]'::jsonb, 'overflow', true) END",
  },
  text_authors: NULLED,
  memory_access: "keep",
  // Ids alone: a session forked from this one is read and written by them.
  memory_folder_ids: "keep",
  memory_write_folder_id: "keep",
  // A purged session takes no next turn to compare it with.
  agents_md_digest: NULLED,
  talk_before: NULLED,
  edited_message: NULLED,
  prepended_turn: "keep",
  prepend_skip_reason: "keep",
  quoted_after: "keep",
  quoted_through: "keep",
  asked_sequence: "keep",
  taken_along_by: "keep",
  first_reply_at: "keep",
  queue_owner: "keep",
  queue_source: "keep",
  queue_since: "keep",
  boundary_stop_requested_at: "keep",
  boundary_stop_reason: "keep",
  boundary_stop_declined_at: "keep",
  sent_by_person: "keep",
  from_person_message: "keep",
  forward_allowed_at: "keep",
  sign_in_again: NULLED,
  document_asks: NULLED,
} as const satisfies Record<string, Left>;

/**
 * A denied permission request of a purged session, the one kind of request
 * that stays: the metrics count its tool call as denied by the session, the
 * tool use and the decision. What was asked and who answered go; the
 * approval checkpoint it names is deleted, so that goes too.
 */
export const DENIED_REQUEST_SKELETON = {
  request_id: "keep",
  session_id: "keep",
  turn_id: "keep",
  attempt_id: "keep",
  kind: "keep",
  payload: { emptied: "'{}'::jsonb" },
  input_hash: { emptied: "''" },
  expires_at: "keep",
  resolved_at: "keep",
  created_at: "keep",
  answer: { emptied: "jsonb_build_object('decision', 'deny')" },
  answered_at: "keep",
  answer_sequence: "keep",
  answer_receipt_id: "keep",
  answered_by: NULLED,
  answered_by_kind: "keep",
  answer_surface: "keep",
  answer_decision_id: "keep",
  session_allow_subject: NULLED,
  allow_subject: NULLED,
  settled_at: "keep",
  settled_outcome: "keep",
  settled_reason: "keep",
  settled_answer_result: "keep",
  tool_use_id: "keep",
  tool: "keep",
  park_at: "keep",
  parked_expires_at: "keep",
  parked_at: "keep",
  delivered_at: "keep",
  checkpoint_ref: NULLED,
} as const satisfies Record<string, Left>;

/** The SET list that empties a row to its skeleton. */
export function emptiedColumns(skeleton: Record<string, Left>): SQL {
  return sql.raw(
    Object.entries(skeleton)
      .flatMap(([column, left]) =>
        left === "keep" ? [] : [`"${column}" = ${emptiedTo(column, left)}`],
      )
      .join(", "),
  );
}

function emptiedTo(column: string, left: Exclude<Left, "keep">): string {
  if (left.unless === undefined) return left.emptied;
  const kept = [`"${column}" IS NULL`];
  if (left.unless.length > 0) {
    const codes = left.unless.map((code) => `'${code.replaceAll("'", "''")}'`);
    kept.push(`"${column}" IN (${codes.join(", ")})`);
  }
  return `CASE WHEN ${kept.join(" OR ")} THEN "${column}" ELSE ${left.emptied} END`;
}
