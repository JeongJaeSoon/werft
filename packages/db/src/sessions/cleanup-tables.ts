import { RECORDS_ON_PURGE } from "../records.ts";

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
 * with it by a cascade). A table that is a record of what happened has its
 * answer in records.ts; the ones written here are no records.
 */
export const SESSION_TABLES_ON_PURGE = {
  ...RECORDS_ON_PURGE,
  achievement_judgments: "keep",
  // What a session waited for and how it ended. The note, its one text, is
  // empty once the wait has ended, or at the latest once its session closed.
  agent_waits: "keep",
  // Which work it was told of, by id: what a session told of this one holds
  // is read through it.
  agent_work_reads: "keep",
  approval_checkpoint_voids: "purge",
  approval_spends: "purge",
  approval_checkpoints: "purge",
  // The usage ledger and the provider exchanges point at it. Its one text, why
  // it ended, goes with a deletion of the conversation.
  attempts: "keep",
  checkpoint_bundle_verdicts: "purge",
  checkpoint_file_changes: "purge",
  checkpoint_output_expiries: "purge",
  checkpoint_output_objects: "purge",
  checkpoint_outputs: "purge",
  checkpoint_restore_check: "purge",
  checkpoints: "purge",
  // Where the work went on in Slack, no text, like its links.
  code_channels: "keep",
  control_intents: "purge",
  conversation_engagements: "keep",
  // What a session was told goes with its conversation's turn. The note, its
  // one text, is empty once that turn has had it, and as the conversation is
  // hidden, which comes before any purge.
  conversation_follow_ups: "keep",
  // Who asked to have it hidden and what became of it: ids and times.
  conversation_hide_requests: "keep",
  // Kept because conversation_judgments points at it; the copy of a turn's
  // text an old web input holds is emptied.
  conversation_inputs: "keep",
  conversation_judgments: "keep",
  conversation_topics: "keep",
  conversation_turn_sessions: "keep",
  executions: "purge",
  // Which comments on GitHub called it: who wrote them and their numbers, no
  // text. The row is what keeps one from being taken for a new call.
  github_mentions: "keep",
  // Which pull requests were its work: numbers and times, like its links.
  github_work: "keep",
  github_workflow_dispatches: "keep",
  // No text; it is what the line in Slack loses the session's words by.
  handoff_lines: "keep",
  // That it is hidden stays true of what the purge leaves.
  hidden_conversations: "keep",
  hidden_sessions: "keep",
  // Operator notice: its session ids are a JSON array, not a key.
  lost_checkpoint_notices: "keep",
  mcp_account_asks: "purge",
  mcp_connection_waits: "purge",
  memory_documents: "keep",
  memory_dropped_paths: "keep",
  memory_harvest_answers: "keep",
  memory_harvest_refusals: "keep",
  // The memory files themselves stay.
  memory_mounts: "purge",
  memory_revisions: "keep",
  // A closed session has none.
  memory_unsaved_files: "keep",
  message_files: "purge",
  // How many calls a session made in a day: kept with the calls, or the day's
  // figures would not add up to them.
  model_call_day_places: "keep",
  no_approver_notices: "purge",
  // That it updated a repository's packages, by id: a session that goes on
  // from it holds what it said.
  package_update_sessions: "keep",
  // But for a denied permission request, which stays emptied: the metrics
  // count its call as denied by it.
  pending_requests: "purge",
  permission_grants: "purge",
  // As a routine's runs below.
  person_routine_runs: "keep",
  provider_exchanges: "keep",
  pull_requests: "keep",
  push_follow_ups: "purge",
  push_intents: "purge",
  push_requests: "purge",
  queue_messages: "purge",
  // The sessions asked for the repository's setup, by id.
  repository_environments: "keep",
  retired_catalog_mcp_notices: "purge",
  // A routine's run history, no text; the sessions row it names stays.
  // The instructions a person was asked about, whole.
  routine_cards: "purge",
  routine_runs: "keep",
  session_achievements: "keep",
  // But for which session it carried on, on a row that stays emptied.
  session_carried_turns: "purge",
  session_cleanups: "keep",
  session_commit_attributions: "keep",
  // Which ended thread it goes on from: ids and a time.
  session_continuations: "keep",
  session_ending_notices: "purge",
  session_endings: "purge",
  session_event_archives: "purge",
  // Its own alone: what others keep of it is theirs.
  session_file_origins: "purge",
  // Where a session came from; its one text, the first input, is emptied
  // when the request ends.
  session_forks: "keep",
  session_links: "keep",
  session_model_usage: "keep",
  session_opened_files: "purge",
  session_outcomes: "keep",
  session_own_work: "keep",
  session_package_notices: "purge",
  session_posts: "purge",
  session_pre_metering_cost: "keep",
  session_progress_notes: "purge",
  session_pushes: "purge",
  session_repository_attachments: "purge",
  session_repository_commands: "purge",
  session_repository_pins: "purge",
  session_sent_files: "purge",
  session_share_targets: "purge",
  session_shares: "purge",
  session_signal_windows: "purge",
  session_stops: "purge",
  session_unread_files: "purge",
  session_title_requests: "purge",
  slack_outbox: "purge",
  // A conversation record that goes with its conversation turn, not the session.
  task_proposals: "keep",
  task_thread_mirrors: "purge",
  // The thread a personal session was attached to, no text, like its links.
  thread_personal_sessions: "keep",
  told_errors: "purge",
  // One line a tool, read with tool_calls.
  tool_descriptions: "keep",
  turn_continuations: "purge",
  unassigned_sessions: "purge",
  // Digests of web addresses, and the few reads under way.
  web_addresses: "purge",
  web_read_grants: "purge",
  // Tokens of an attempt, nothing a reader sees; no aggregate trigger.
  worker_credentials: "purge",
  // Operator record of an image; its execution_id names no session row.
  worker_image_refusals: "keep",
  worker_launches: "purge",
} as const satisfies Record<string, "purge" | "keep">;
