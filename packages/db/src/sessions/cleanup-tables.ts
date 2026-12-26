/**
 * What the purge of a session long unused does with the rows of each table
 * that names a session, by a foreign key to sessions or a column ending in
 * session_id: purge them with the session's content, or keep them. Kept are
 * usage and cost, the records of what it left outside (pull requests,
 * commits, workflow runs and its threads), its achievements with their
 * titles, audits that keep their own days, memory, and the conversation
 * records the cleanup does not reach; a deletion of its conversation goes
 * further (testing/words-at-deletion.ts). The sessions row itself stays, its
 * content columns emptied, and so do its turns (cleanup-skeleton.ts): usage
 * counts both as they are read. A table whose delete trigger counts its rows
 * again is kept, or the count would fall. A table that names a session goes
 * here when it is added, and so does a table with a foreign key to one that
 * is purged (a row that outlived it would block its delete, or be deleted
 * with it by a cascade).
 */
export const SESSION_TABLES_ON_PURGE = {
  achievement_judgments: "keep",
  // What a session waited for and how it ended. The note, its one text, is
  // empty once the wait has ended, or at the latest once its session closed.
  agent_waits: "keep",
  approval_checkpoint_voids: "purge",
  approval_spends: "purge",
  approval_checkpoints: "purge",
  // The usage ledger and the provider exchanges point at it. Its one text, why
  // it ended, goes with a deletion of the conversation.
  attempts: "keep",
  authz_decisions: "keep",
  checkpoint_bundle_verdicts: "purge",
  checkpoint_file_changes: "purge",
  checkpoint_output_objects: "purge",
  checkpoint_outputs: "purge",
  checkpoint_restore_check: "purge",
  checkpoints: "purge",
  control_intents: "purge",
  conversation_engagements: "keep",
  // Who asked to have it hidden and what became of it: ids and times.
  conversation_hide_requests: "keep",
  // Kept because conversation_judgments points at it; the copy of a turn's
  // text an old web input holds is emptied.
  conversation_inputs: "keep",
  conversation_judgments: "keep",
  conversation_turn_sessions: "keep",
  conversation_turns: "keep",
  // An audit of what the session reached; never deleted (no code removes audit rows).
  egress_accesses: "keep",
  egress_requests: "keep",
  // A refusal is a record of what the session tried; never deleted (no code
  // removes audit rows, the workspace's audit retention only sets a listing window).
  egress_denials: "keep",
  events: "purge",
  executions: "purge",
  github_workflow_dispatches: "keep",
  // That it is hidden stays true of what the purge leaves.
  hidden_conversations: "keep",
  hidden_sessions: "keep",
  // What set the agent moving, with no text; its turn is kept too.
  inbound_events: "keep",
  // Operator notice: its session ids are a JSON array, not a key.
  // What was decided for the session, with the launch it was used for named
  // by id alone: the launch row goes with the purge, the plan stays.
  launch_plans: "keep",
  lost_checkpoint_notices: "keep",
  mcp_account_asks: "purge",
  memory_candidates: "keep",
  memory_documents: "keep",
  memory_dropped_paths: "keep",
  memory_harvest_answers: "keep",
  memory_harvest_refusals: "keep",
  // The memory files themselves stay.
  memory_mounts: "purge",
  memory_promotions: "keep",
  memory_revisions: "keep",
  // How many calls a session made in a day: kept with the calls, or the day's
  // figures would not add up to them.
  model_call_day_places: "keep",
  // No text; kept as long as provider_usage, which holds the same calls' cost.
  model_calls: "keep",
  no_approver_notices: "purge",
  // But for a denied permission request, which stays emptied: the metrics
  // count its call as denied by it.
  pending_requests: "purge",
  permission_grants: "purge",
  provider_exchanges: "keep",
  provider_usage: "keep",
  pull_requests: "keep",
  push_follow_ups: "purge",
  push_intents: "purge",
  push_requests: "purge",
  queue_messages: "purge",
  retired_catalog_mcp_notices: "purge",
  // A routine's run history, no text; the sessions row it names stays.
  routine_runs: "keep",
  session_achievements: "keep",
  session_cleanups: "keep",
  session_commit_attributions: "keep",
  session_ending_notices: "purge",
  session_endings: "purge",
  session_event_archives: "purge",
  // Where a session came from; its one text, the first input, is emptied
  // when the request ends.
  session_forks: "keep",
  session_links: "keep",
  session_model_usage: "keep",
  session_outcomes: "keep",
  session_pre_metering_cost: "keep",
  session_progress_notes: "purge",
  session_pushes: "purge",
  session_repository_attachments: "purge",
  session_repository_commands: "purge",
  session_repository_pins: "purge",
  session_share_targets: "purge",
  session_shares: "purge",
  session_stops: "purge",
  session_unread_files: "purge",
  session_title_requests: "purge",
  slack_outbox: "purge",
  // A conversation record that goes with its conversation turn, not the session.
  task_proposals: "keep",
  task_thread_mirrors: "purge",
  // The thread a personal session was attached to, no text, like its links.
  thread_personal_sessions: "keep",
  tool_call_audits: "keep",
  // Its delete trigger counts the calls left: a delete would lower the count.
  tool_calls: "keep",
  // One line a tool, read with tool_calls.
  tool_descriptions: "keep",
  turn_continuations: "purge",
  // Emptied to a skeleton: usage and the metrics count turns as they are read.
  turns: "keep",
  unassigned_sessions: "purge",
  // Tokens of an attempt, nothing a reader sees; no aggregate trigger.
  worker_credentials: "purge",
  // Operator record of an image; its execution_id names no session row.
  worker_image_refusals: "keep",
  worker_launches: "purge",
  // Legacy heartbeat table; pod_id is a worker's name, no foreign key.
  workers: "keep",
} as const satisfies Record<string, "purge" | "keep">;
