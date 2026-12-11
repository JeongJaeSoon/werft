import { type SQL, sql } from "drizzle-orm";

/**
 * A column of a row the purge leaves as a skeleton: kept as it is, or
 * emptied to the SQL value given. Emptied is what a person or the model
 * wrote, where it came from, its trace, and settings and pointers to what
 * the purge deletes; kept is state, times, ids, counts and cost. A column
 * goes here when it is added to its table.
 */
type Left = "keep" | { readonly emptied: string };

const NULLED = { emptied: "NULL" } as const;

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
  checkpoint_pending_attempt_id: NULLED,
  checkpoint_fallback_revision: NULLED,
  checkpoint_restore_attempt_id: NULLED,
  context_reset_turn_sequence: NULLED,
  context_reset_checkpoint_revision: NULLED,
  last_transcript_persisted_at: "keep",
  workspace_reclaim_id: "keep",
  workspace_reclaim_workspace_id: "keep",
  workspace_reclaim_claimed_at: "keep",
  workspace_reclaimed_at: "keep",
  workspace_retained_until: "keep",
  dormant_since: "keep",
  checkpoint_collection_settled_at: "keep",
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
  runtime_spec: NULLED,
  spec_source: NULLED,
  spec_source_digest: NULLED,
  spec_digest: NULLED,
  platform_prompt: NULLED,
  cost_usd: "keep",
  provider_tokens: "keep",
  input_announced: "keep",
  execution_revoked_at: "keep",
  execution_revoked_reason: "keep",
  source_deleted_at: "keep",
  restore_attempt_id: "keep",
  restore_failure_count: "keep",
  restore_retry_at: "keep",
  restore_failure_reason: "keep",
  partition: "keep",
  pause_reason: "keep",
  paused_at: "keep",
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
  env_start: NULLED,
  extensions: NULLED,
  legacy_runtime_configs: NULLED,
  personal_subjects: "keep",
  task_request: NULLED,
  task_interpretation: NULLED,
  // Its rules, no text: what says the session was a task.
  task_closing: "keep",
  task_closed_reason: "keep",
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
  status: "keep",
  started_at: "keep",
  ended_at: "keep",
  result_json: {
    emptied:
      "CASE WHEN (result_json ->> 'cost_usd') IS NOT NULL THEN jsonb_build_object('cost_usd', result_json -> 'cost_usd') END",
  },
  attempt_id: "keep",
  delivery_started_at: "keep",
  terminal_reason: "keep",
  outcome_unknown: "keep",
  created_at: "keep",
  actor_id: "keep",
  channel: "keep",
  slack_message: NULLED,
  trace_context: NULLED,
  usage_basis: "keep",
  usage_team_id: "keep",
  requester_kind: "keep",
  requester_id: "keep",
  requester_auth: NULLED,
  caller_channel: NULLED,
  caller_limit_digest: NULLED,
  sources: NULLED,
  memory_access: "keep",
  prepended_turn: "keep",
  prepend_skip_reason: "keep",
  first_reply_at: "keep",
  queue_owner: "keep",
  queue_source: "keep",
  queue_since: "keep",
  boundary_stop_requested_at: "keep",
  boundary_stop_reason: "keep",
  boundary_stop_declined_at: "keep",
  sent_by_person: "keep",
  from_person_message: "keep",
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
        left === "keep" ? [] : [`"${column}" = ${left.emptied}`],
      )
      .join(", "),
  );
}
