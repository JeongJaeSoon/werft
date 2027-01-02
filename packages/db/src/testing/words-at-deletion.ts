// Test fixtures only: what a deletion of a conversation leaves of its words.

/**
 * Every column a word could be put in, of every table, by what a deletion of
 * a conversation leaves there:
 *
 * - `-col`: words of the conversation, or a title or file name made of them.
 *   None is left: the row goes, or the column is emptied.
 * - `+col`: may hold some, and stays. Each is named in the docs
 *   (reference/storage, "What a deletion leaves").
 * - `col`: never holds any: an id, a state, a digest, a name of the platform,
 *   or a setting a person typed on another screen.
 *
 * A column the database keeps to a set of values is not listed. Neither is a
 * table the purge of a session deletes, by the map of
 * `sessions/cleanup-tables.ts`; of the rows that purge empties, the map of
 * `sessions/cleanup-skeleton.ts` says to what.
 */
export const WORDS_AT_DELETION: Readonly<Record<string, string>> = {
  // The conversation.
  channel_introductions: "channel_id inviter_slack_user_id -drafts posted_ts",
  channel_summaries: "team_id channel_id",
  channel_summary_line_sources:
    "team_id channel_id ts speaker_kind speaker_id thread_ts",
  channel_summary_lines: "team_id channel_id -text",
  channel_summary_versions: "team_id channel_id",
  conversation_calls:
    "token_hash connection_id path model exchange_id usage release_id call_key reserve_priced_by priced_by",
  conversation_engagements: "team_id channel_id ts",
  conversation_follow_ups:
    "asked_by_kind asked_by_id source_ts -note end_reason",
  conversation_hide_requests: "state reason",
  conversation_inputs:
    "slack_team_id slack_channel_id slack_ts requester_kind requester_id client_message_id -body slack_mirror body_sha256 not_started_reason time_zone",
  conversation_judgments:
    "slack_team_id slack_channel_id refs sources release_id call_key outcome decision reason rule_decision rule_reason summary target_ts answer task_reply_kind start_result",
  conversation_runtime_tokens:
    "seat token_hash origin enrolled_via revoke_reason",
  conversation_topic_sessions: "sources basis instructions_digest",
  conversation_topic_summaries: "-text",
  conversation_topic_summary_sources: "slack_ts slack_team_id slack_channel_id",
  conversation_topics:
    "conversation_kind slack_team_id slack_channel_id slack_thread_ts",
  conversation_turn_channel_reads: "team_id channel_id channel_name",
  conversation_turn_permits:
    "token_hash connection_id path model call_key read_tools",
  // The turn as it was handed over is sealed, and goes with its turn.
  conversation_turn_queue:
    "state turn_nonce turn_ciphertext outcome priority_class requester_kind requester_id search_pass",
  conversation_turn_repository_reads: "repository -path commit_sha",
  conversation_turns:
    "requester_kind requester_id -input_text -decision_reason -answer_text sources told input_posts release_id limit_reached limit_reached_by given_up_by -task_draft slack_subject task_effect task_refused end_reason end_detail trace_context -routine_draft found_by_search",
  conversations: "team_id channel_id channel_state channel_name",
  hidden_conversations:
    "slack_team_id slack_channel_id slack_thread_ts state reason delete_reason",
  routine_cards: "act subject -before -changes target channel_id thread_ts",
  routine_proposals: "channel_id thread_ts -draft state found_by_search",
  task_proposal_sources: "team_id channel_id ts",
  task_proposals:
    "source_ts -draft withdrawn_reason start_reply_ts source_kind target_key importance start_post_ts target_state undated_changes",

  // What Slack sent and was sent. A post's row goes with its session's purge
  // or its look-around proposal, and one of the thread, or of the DM itself
  // while the talk was on or for a message that goes, is emptied.
  code_channels:
    "origin_channel_id origin_thread_ts requested_slack_user_id locale refusal channel_id pull_request_shown",
  deleted_sources: "team_id channel_id ts",
  // The text, sealed, goes with its mark.
  edited_sources: "team_id channel_id ts edited_nonce edited_ciphertext",
  judgment_batches: "slack_team_id slack_channel_id release_id state",
  judgment_channel_tallies: "slack_team_id slack_channel_id",
  mention_thread_statuses: "team_id channel_id thread_ts",
  slack_held_files: "team_id channel_id ts file_id -name",
  slack_inbound_events:
    "team_id app_id event_id event_type event_subtype drop_reason -payload author_user_id conversation_key drop_fields trace_context",
  slack_emoji_asks: "team_id channel_id post_ts ts",
  slack_finish_tells: "team_id channel_id ts slack_user_id",
  // Names, until it is sent.
  slack_member_notices:
    "source_key kind slack_user_id facts slack_ts standing_channel_id error_code",
  // The start of a conversation's id, never what was said in it.
  system_notices: "source_key kind facts",
  slack_outbox:
    "channel_id thread_ts slack_user_id -body dedupe_key slack_ts error_code settle_rendered settle_error sources progress_key progress_ts",
  slack_post_authors: "team_id channel_id ts author_kind author_id -files",
  // `says` is one of the fixed lines of a notice, by the name in `tells`.
  slack_post_removals: "channel_id ts tells says",
  slack_request_marks: "team_id channel_id ts ask_ts shown placed",
  slack_thread_status: "sent_status disabled_reason",

  // Its sessions. The branch is the one a session began on.
  sessions:
    "claude_session_id owner_id repo_url +branch pod_id execution_id repository_id agent_release_id checkpoint_pending_reason -checkpoint_pending_cause checkpoint_pending_attempt_id workspace_reclaim_id workspace_reclaim_workspace_id checkpoint_restore_attempt_id execution_revoked_reason restore_attempt_id -restore_failure_reason partition repository_mode -title model pause_reason permission_wait_override first_worker_image runtime_engine runtime_sdk_version runtime_cli_version runtime_profile_sha256 attached_repository_ids platform_prompt github_policy_start mcp_start extensions legacy_runtime_configs runtime_spec spec_source spec_source_digest spec_digest engine_settings_start usage_basis requester_kind requester_id caller_limit caller_limit_digest workspace_mcp_start -task_request -task_interpretation task_closing task_closed_reason release_unapplied_id release_unapplied_reason execution_revoked_by admin_stop workspace_stamp workspace_away_attempt_id told_channel_ids found_by_search handed_share_scope",
  turns:
    "-message -talk_before -edited_message status -result_json attempt_id -terminal_reason error_code slack_message trace_context time_zone usage_basis requester_kind requester_id caller_channel caller_limit_digest requester_auth sources prepend_skip_reason queue_owner queue_source boundary_stop_reason agents_md_digest text_authors sign_in_again document_asks",
  // One a person denied stays, emptied; the others go.
  pending_requests:
    "request_id attempt_id kind -payload input_hash -answer settled_outcome tool_use_id tool answered_by settled_reason settled_answer_result checkpoint_ref session_allow_subject allow_subject answered_by_kind",

  // What its sessions leave beside their own rows.
  achievement_judgment_exchanges: "exchange_id reserve connection_id",
  achievement_judgment_usage: "exchange_id",
  achievement_judgments:
    "owner_id rules -evidence_ids input_digest backend connection_id error_code token_hash",
  // Its note goes as it ends, or with a deletion where a restart ended it.
  agent_waits:
    "repository_id commit_sha slack_thread_key baseline -note asked_by_kind asked_by_id failure_shapes held_reason end_reason +push_branch source_ts asker_root",
  agent_work_reads: "channel_ids",
  attempts:
    "id execution_id state -end_reason model agent_release_id builtin_tools image_packages_digest egress_ca_fingerprints",
  github_mention_reads: "repository_id app_slug",
  // `heard` is a digest of the ids GitHub gave the comments after it.
  github_mentions:
    "repository_id source author_login state outcome answers head_sha +base heard told_attempt_id",
  github_work: "repository_id end_reason",
  inbound_events: "dedupe_key target_kind origin_ref facts payload reason",
  launch_plans:
    "runtime deviation agent_level worker_launch_id image runtime_class_name disk extensions docker_deviation docker_policy repository_configs tools tool_deviation",
  lost_checkpoint_notices: "session_ids",
  package_update_sessions: "repository_id",
  session_achievements:
    "owner_id agent_release_id -title link -evidence_id -payload -review_note",
  session_cleanups: "state share_scope slack_notice deferred_reason",
  // Null or one of two fixed reasons: its CHECK takes nothing else.
  session_continuations: "not_carried",
  // On the sessions that go on from it: the places of its messages, and a
  // digest of each file attached to them.
  session_file_origins: "team_id channel_id ts file_id file_sha256",
  session_forks:
    "owner_id request_key source_manifest_ref source_manifest_sha256 source_manifest_version status failure_reason copied -first_input origin",
  session_links:
    "owner_id surface_ref channel_id thread_id opened_by_ts release_id report_mode",
  session_model_usage: "model",
  thread_personal_sessions: "channel_id thread_ts unmarked_attempt_id",
  tool_call_outcomes: "name outcome",
  tool_calls: "attempt_key tool_use_id name",
  // How the engine describes the tool.
  tool_descriptions: "name description",
  worker_image_refusals:
    "image assumed_engine assumed_sdk_version assumed_cli_version claimed execution_id",

  // What they handed to another agent, and what the two wrote.
  agent_handoffs:
    "giver_source_ts share_scope told_channels send_key -title -asked_posts asked_auth end_reason end_detail",
  handoff_lines: "channel_id look",
  handoff_messages: "written_key -body sources text_authors",
  handoff_wakes: "told",

  // What they wrote in GitHub, which has it as well.
  agent_pushed_branches: "+branch",
  github_workflow_dispatches: "repository_id agent_release_id workflow +ref",
  pull_requests: "url owner_id repository_id +head +base",
  session_commit_attributions:
    "digest author_name author_email co_author_name co_author_email agent_session",
  session_outcomes:
    "owner_id agent_release_id url repository_id external_id state check_error +metadata",

  // Memory: its files stay, and what was not taken into one goes.
  memory_documents: "session_owner_id +path",
  memory_dropped_paths: "-path handed_attempt_id",
  memory_folders: "key slack_team_id channel_id",
  memory_harvest_answers: "request_sha256 -answer",
  memory_harvest_refusals: "-path body_sha256 cause",
  memory_index_lines: "line_sha256 sources",
  // Of the lines deleted from a file it keeps digests alone.
  memory_revisions: "+title +body body_sha256 sources +unmerged removed",
  memory_secret_scans: "rules",
  memory_unsaved_files: "-path attempt_id",

  // Routines: the draft of one goes with the conversation, the routine stays.
  // A run's findings are emptied as it opens its session or ends, days before.
  look_around_channels: "channel_id channel_name state reason findings",
  // How far a repository had come: a commit, a digest, or a number and a time.
  look_around_marks: "repository_id mark",
  person_routine_runs: "state reason",
  person_routines:
    "agent_kind +name +instructions asked_on came_of schedule time_zone state paused_reason",
  routine_runs:
    "state reason notice_ts marks unread_targets place_reads update_under_way",
  routines:
    "+name +instructions schedule time_zone channel_id thread_ts state paused_reason kind sources instructions_by_kind found_by_search updates_repository_id told_updates",

  // Audits.
  audit_export_backfills: "table_name",
  audit_export_bundles: "object_key version_id sha256 table_name",
  audit_export_marks: "table_name",
  audit_export_status: "state",
  authz_decision_repeats: "read_key",
  // Why the primary owner read it, in their own words.
  authz_decisions:
    "owner_id principal_kind principal_id agent_release_id linked_account_id surface action resource_kind resource_id reason_code +justification policy_version request_id access_axis via granted rule_mode team_snapshot justification_category justification_reference",
  egress_accesses: "attempt_id route route_ref +host allowed_by",
  egress_denials: "attempt_id +host reason method hint connection_reason",
  egress_requests:
    "attempt_id requester_kind requester_id key_subject method +host +path end_reason identity",
  // What stays is the branch of a push; the files it was refused for go.
  receipts: "owner_id operation target_ref +result -error actor request_id",
  slack_uninstall_purges: "counts",
  tool_call_audits:
    "owner_id attempt_id call_key tool_use_id parent_tool_use_id tool_name mcp_server input_sha256 basis agent_release_id principal_kind principal_id surface pending_request_id answered_by answer_surface requester_kind requester_id",

  // Usage and cost.
  budget_adjustments: "call_id",
  budget_reservations: "call_id resolution",
  model_call_archives: "object_key version_id sha256",
  model_call_day_hours: "connection_id model ended_as",
  model_call_day_sums: "connection_id model kind ended_as",
  model_calls:
    "exchange_id connection_id attempt_id model stream_error provider_request_id provider_message_id",
  provider_call_line: "connection_id model line_key owner_key",
  provider_exchanges: "exchange_id attempt_id reserve priced_by price_version",
  provider_line_outs: "connection_id model owner_key",
  provider_refusals: "connection_id model",
  provider_throttles: "connection_id model",
  provider_usage:
    "exchange_id attempt_id model speed inference_geo request_model price_version",
  provider_usage_totals: "model priced_by",
  tool_call_days: "scope_key agent_key name",
  turn_failed_totals: "error_code",
  turn_settled_totals: "status",

  // The platform's own work.
  applied_deletion_records: "record_id",
  auth_attempt_windows: "key",
  checkpoint_output_totals: "scope",
  deletion_replay: "served_by written_in",
  idempotency_keys: "principal operation resource key payload_hash",
  installation_component_addresses: "addresses",
  installation_config: "key value",
  installation_host_addresses: "host address",
  isolation_checks: "fingerprint reason_codes details node pod_uid",
  monitoring_connections: "source target signals environment_url",
  monitoring_metric_turns: "source told",
  monitoring_signal_states: "source signal failure_reason",
  outcome_refresh_quotas: "quota_key",
  package_advisory_list: "content sha256 checked_sha256",
  tool_version_list: "content sha256",
  fetched_file_list: "content sha256",
  // Only what a public registry gave under that name: no private package's.
  package_alerts: "registry name version advisory_id",
  package_allowances: "registry name version",
  package_versions: "registry name version",
  // A repository's setup is its default branch's own, and what it printed is
  // of no session: no conversation is given to it.
  environment_build_files:
    "digest reason method url user_agent accept location told sha256",
  environment_build_packages: "registry name version early",
  environment_builds:
    "repository_id commit_sha plan base_hash image operation_id nonce_hash token_hash trace_hash client hosts blocked log arch sha256",
  repository_environments: "repository_id branch commit_sha plan image",
  // What GitHub's Dependabot says of the repository.
  repository_dependabot_alerts: "repository_id packages",
  // What public registries and the repository's default branch hold.
  repository_lockfiles: "repository_id commit_sha versions checked_sha256",
  repository_vulnerable_packages:
    "repository_id registry name version fixed advisories",
  pending_deletion_records: "record_id body",
  repository_docker_notices: "repository_id config_commit",
  slack_outbox_rate_blocks: "scope",
  storage_usage: "scope",
  telemetry_sender_tokens: "token_hash",
  worker_image_packages: "digest packages",

  // Agents and what they may do.
  achievement_categories: "name",
  achievement_rules: "title definition",
  achievement_types: "key name",
  agent_activation_events: "release_id previous_release_id actor",
  agent_caller_limits:
    "target_kind channel_id tools_deny repositories mcp_servers",
  auto_mode_allow_rules: "text",
  agent_github_settings:
    "repositories features actions_allow start_repository_id push_attached",
  agent_identities: "external_principal_id credential_ref",
  agent_mcp_server_settings:
    "state blocked_tools ask_tools release_denies_held only_tools",
  agent_releases:
    "id card_sha256 runtime_config_snapshot effective_tools policy_pins repository_id runtime_spec spec_source spec_source_digest spec_digest connection_id instructions_snapshot",
  agent_routine_digests: "starts_at ends_at time_zone",
  // The names of what a change of team cut, all set on other screens.
  agent_team_changes: "record",
  agent_versions: "card content_sha256",
  agent_workspace_mcp_server_tools: "blocked",
  agents:
    "slug name active_release_id builtin_tools release_denies_standing description draft_failure draft_connection_id slack_allowed_bot_user_ids emergency_stop_reason character_kind character_color",
  channel_contexts: "team_id channel_id",
  extension_attachments: "scope name",
  extension_bundles: "name digest label manifest git gate",
  skill_default_installs: "name",
  skill_git_sources:
    "name repository path ref last_check check_again auto_approve",
  skill_repositories:
    "repository ref license last_commit last_sync check_again source_name",
  skill_repository_skills:
    "path name description license tree_sha passed_tree_sha listing_issues last_gate notice",
  surface_bindings:
    "external_surface_id ceiling_actions ceiling_disclosure membership membership_error emergency_stop_reason emergency_stop_prior_mode listen_changed_via shared_organizations",

  // The workspace, its people and its connections.
  api_connection_fields: "env_name placement param_name fake_prefix",
  api_connection_hosts: "host",
  api_connection_keys: "subject",
  api_connections: "name subject_kinds methods path_patterns",
  api_keys: "key_hash owner_id scopes name",
  catalog_repositories:
    "id owner name url branch auth credential_source carried_auth carried_binding",
  catalog_repository_github_apps: "repository_id",
  credential_bindings: "credential_ref",
  egress_allow_request_agents: "note denied_methods",
  egress_allow_requests: "host state scope reason",
  egress_bundle_entries: "kind host methods path_patterns network source",
  egress_bundles: "name note",
  egress_cas:
    "state certificate fingerprint key_nonce key_ciphertext wrapped_key key_ref",
  github_app_manifest_states: "state_hash owner_login",
  github_apps: "slug name html_url api_base permissions client_id",
  github_installation_snapshots: "installations",
  github_installation_states: "state_hash",
  github_packages_settings: "allowlist token_login",
  github_webhook_deliveries: "event repository",
  github_webhook_mismatches: "hours",
  github_webhook_settings: "public_url",
  github_workspace_settings: "ceiling repository_ceiling",
  held_address_notices: "address told_as",
  invites: "email token_hash",
  key_custody: "key_ref work_key next_key_ref next_work_key",
  linked_accounts:
    "external_tenant external_user_id revoked_reason verified_via external_tenant_name external_user_name",
  login_directories: "kind token_hash account_email company_id broken_reason",
  login_directory_people:
    "external_id former_external_id company_id user_name profile addresses off_as",
  login_methods: "issuer subject account_id email_at_link",
  login_providers:
    "display_name issuer authorization_endpoint token_endpoint jwks_uri userinfo_endpoint signing_algs client_id allowed_domains jit_role",
  mcp_token_revocations:
    "subject account_email oauth token nonce ciphertext wrapped_key key_ref",
  member_teams: "name managing_slack_channel_id",
  memberships: "disabled_via blocked_via",
  password_resets: "token_hash",
  provider_connections:
    "id definition credential_source replaces_auth models carried_auth billing_overrides",
  repository_configs:
    "repository_id branch reason head_commit good_commit good_config",
  retired_catalog_mcp: "name url credential_ref",
  secret_values: "owner_ref purpose nonce ciphertext wrapped_key key_ref last4",
  setup_links: "token_hash email",
  slack_account_states: "team_id slack_user_id",
  // Asked of the agent's introduction alone, which a person typed.
  slack_app_questions: "tried_of made_of questions sent",
  slack_apps:
    "app_id client_id redirect_url created_by_token_user created_in_team signing_secret_ref client_secret_ref bot_token_ref events_error events_url manifest_sync_error bot_scopes notice_hold notice_hold_channel_id notice_outbox_key",
  slack_channel_kind_checks: "channel_id",
  slack_channel_lifecycle: "channel_id",
  slack_channel_member_cache: "channel_id member_ids",
  slack_config_tokens: "issuer_user_id issuer_team_id previous_issuer_user_id",
  slack_install_states: "state_hash team_id redirect_url return_to",
  slack_installations: "app_id team_id bot_user_id",
  slack_member_check_failures: "channel_id",
  slack_people_kinds: "slack_user_id",
  slack_settings: "events_public_url",
  user_photos: "bytes version",
  users: "email former_email password_hash display_name",
  web_sessions: "token_hash user_agent",
  web_task_drafts: "-body repository sources -accepted_body",
  // The tools here and on the server are what it answers when asked for its
  // list, names and marks: nothing of a conversation is sent to ask for it.
  // The default folder is one a manager picked, by the name it has there.
  workspace_mcp_connections:
    "reauth_reason pending_state_sha256 granted_scope auth_kind tool_list seen_tools account default_folder",
  workspace_mcp_server_icons: "bytes version",
  workspace_mcp_servers:
    "name url oauth tools tool_choices tools_off tools_read_only tools_unlistable accepted_auth_kinds connection_layers",
  workspace_permission_policies: "policy",
  workspaces: "slug name settings",
};

const marked = (mark: "-" | "+") =>
  Object.entries(WORDS_AT_DELETION).flatMap(([table, columns]) =>
    columns
      .split(" ")
      .filter((column) => column.startsWith(mark))
      .map((column) => `${table}.${column.slice(1)}`),
  );

/** The columns, by `table.column`, that hold no word of it afterwards. */
export const EMPTIED_WORDS: readonly string[] = marked("-");

/** Those that may hold some, which the docs name. */
export const LEFT_WORDS: readonly string[] = marked("+");
