/**
 * What each metric is called when it leaves over OTLP, beside the name
 * /metrics gives it: the key is the Prometheus name without its prefix. A
 * family's name is a key of this table, so one added without its OTLP name
 * does not compile. Units are UCUM, as OTLP asks.
 */
export const OTEL_METRICS = {
  sessions: { name: "werft.sessions", unit: "{session}" },
  sessions_open: { name: "werft.sessions.open", unit: "{session}" },
  sessions_by_worker_image: {
    name: "werft.sessions.by_worker_image",
    unit: "{session}",
  },
  turns_total: { name: "werft.turns", unit: "{turn}" },
  turns_failed_total: { name: "werft.turns.failed", unit: "{turn}" },
  turn_duration_seconds: { name: "werft.turn.duration", unit: "s" },
  turns_outcome_unknown: {
    name: "werft.turns.outcome_unknown",
    unit: "{turn}",
  },
  sessions_waiting_for_capacity: {
    name: "werft.sessions.waiting_for_capacity",
    unit: "{session}",
  },
  warm_seats: { name: "werft.warm_seats", unit: "{worker}" },
  sessions_unsaved: { name: "werft.sessions.unsaved", unit: "{session}" },
  held_replies_unanswered: {
    name: "werft.held_replies.unanswered",
    unit: "{reply}",
  },
  unasked_answers_resumed: {
    name: "werft.unasked_answers.resumed",
    unit: "{answer}",
  },
  slack_uninstall_purges_overdue: {
    name: "werft.slack.uninstall_purges.overdue",
    unit: "{install}",
  },
  slack_outbox_row_errors: {
    name: "werft.slack.outbox.row_errors",
    unit: "{post}",
  },
  slack_outbox_oldest_wait_seconds: {
    name: "werft.slack.outbox.oldest_wait",
    unit: "s",
  },
  tool_calls_total: { name: "werft.tool.calls", unit: "{call}" },
  tool_calls: { name: "werft.tool.calls.by_outcome", unit: "{call}" },
  provider_tokens_total: { name: "werft.provider.tokens", unit: "{token}" },
  provider_cost_usd_total: { name: "werft.provider.cost", unit: "{USD}" },
  provider_throttled: { name: "werft.provider.throttled", unit: "1" },
  provider_throttles_total: {
    name: "werft.provider.throttles",
    unit: "{answer}",
  },
  provider_line_waiting: {
    name: "werft.provider.line.waiting",
    unit: "{call}",
  },
  provider_line_oldest_wait_seconds: {
    name: "werft.provider.line.oldest_wait",
    unit: "s",
  },
  provider_line_agent_waiting: {
    name: "werft.provider.line.agent.waiting",
    unit: "{call}",
  },
  provider_line_agent_oldest_wait_seconds: {
    name: "werft.provider.line.agent.oldest_wait",
    unit: "s",
  },
  provider_line_agent_sent_last_minute: {
    name: "werft.provider.line.agent.sent_last_minute",
    unit: "{call}",
  },
  launch_queue_sessions: {
    name: "werft.launch_queue.sessions",
    unit: "{session}",
  },
  launch_queue_oldest_wait_seconds: {
    name: "werft.launch_queue.oldest_wait",
    unit: "s",
  },
  package_advisory_list_age_seconds: {
    name: "werft.package_advisory_list.age",
    unit: "s",
  },
  seat_handover_requested_total: {
    name: "werft.seat_handover.requested",
    unit: "{worker}",
  },
  seat_handover_duration_seconds: {
    name: "werft.seat_handover.duration",
    unit: "s",
  },
  seat_handover_late_total: {
    name: "werft.seat_handover.late",
    unit: "{worker}",
  },
  scheduler_pass_duration_seconds: {
    name: "werft.scheduler.pass.duration",
    unit: "s",
  },
  scheduler_passes_total: { name: "werft.scheduler.passes", unit: "{pass}" },
  scheduler_pass_launches_total: {
    name: "werft.scheduler.pass.launches",
    unit: "{worker}",
  },
  scheduler_pass_reconciled_total: {
    name: "werft.scheduler.pass.reconciled",
    unit: "{execution}",
  },
  scheduler_pass_idle_stops_total: {
    name: "werft.scheduler.pass.idle_stops",
    unit: "{worker}",
  },
  scheduler_pass_workspaces_scanned_total: {
    name: "werft.scheduler.pass.workspaces_scanned",
    unit: "{volume}",
  },
  scheduler_pass_phase_seconds_total: {
    name: "werft.scheduler.pass.phase.time",
    unit: "s",
  },
  scheduler_last_pass_end_timestamp_seconds: {
    name: "werft.scheduler.last_pass_end",
    unit: "s",
  },
  worker_startups_total: { name: "werft.worker.startups", unit: "{startup}" },
  worker_startup_duration_seconds: {
    name: "werft.worker.startup.duration",
    unit: "s",
  },
  conversation_turns_waiting: {
    name: "werft.conversation.turns.waiting",
    unit: "{turn}",
  },
  conversation_turns_oldest_wait_seconds: {
    name: "werft.conversation.turns.oldest_wait",
    unit: "s",
  },
  conversation_turns_running: {
    name: "werft.conversation.turns.running",
    unit: "{turn}",
  },
  conversation_overheard_unlistened_dropped_total: {
    name: "werft.conversation.overheard.unlistened_dropped",
    unit: "{post}",
  },
  conversation_malformed_answers_total: {
    name: "werft.conversation.malformed_answers",
    unit: "{answer}",
  },
  conversation_repository_reads_total: {
    name: "werft.conversation.repository_reads",
    unit: "{read}",
  },
  egress_denials_last_10m: {
    name: "werft.egress.denials.last_10m",
    unit: "{destination}",
  },
  egress_denials_top_session_last_10m: {
    name: "werft.egress.denials.top_session_last_10m",
    unit: "{destination}",
  },
  tool_denials_last_10m: {
    name: "werft.tool.denials.last_10m",
    unit: "{call}",
  },
  input_queue_oldest_age_seconds: {
    name: "werft.input_queue.oldest_age",
    unit: "s",
  },
  input_storage_used_bytes: {
    name: "werft.input_storage.used",
    unit: "By",
  },
  input_storage_limit_bytes: {
    name: "werft.input_storage.limit",
    unit: "By",
  },
  input_storage_limit_reached: {
    name: "werft.input_storage.limit_reached",
    unit: "1",
  },
  slack_event_responses_total: {
    name: "werft.slack.event_responses",
    unit: "{response}",
  },
  egress_authorizer_refusals_total: {
    name: "werft.egress.authorizer.refusals",
    unit: "{response}",
  },
  model_call_records_dropped_total: {
    name: "werft.model_call.records_dropped",
    unit: "{record}",
  },
  model_call_days_unlike_total: {
    name: "werft.model_call.days_unlike",
    unit: "{read}",
  },
  api_db_connection_wait_seconds: {
    name: "werft.api.db_connection.wait",
    unit: "s",
  },
  malicious_packages_blocked_total: {
    name: "werft.malicious_packages.blocked",
    unit: "{package}",
  },
  conversation_topic_sessions_moved_total: {
    name: "werft.conversation.topic_sessions.moved",
    unit: "{turn}",
  },
} as const satisfies Record<string, { name: string; unit: string }>;

export type FamilyName = keyof typeof OTEL_METRICS;
