/**
 * What becomes of what a column that names a person holds, once that person
 * is disabled:
 * - `ends`: it ends with their access, in the transaction that disables them
 *   (`cutOff`, `endDepartedAsks`), and does not come back with them. What the
 *   whole team sees of it stays: a shared session, an agent's connection.
 * - `asked`: the row stays, and whoever uses it asks whether they are a live
 *   member then. Enabled again, they have it as it was.
 * - `team`: it is the team's or the agent's, whoever made it.
 * - `record`: it says who did something.
 *
 * A new column that names a person goes here with its answer;
 * person-columns.test.ts fails until it does.
 */
type OnDeparture = "ends" | "asked" | "team" | "record";

export const PERSON_COLUMNS: Record<string, Record<string, OnDeparture>> = {
  achievement_categories: { created_by: "record", archived_by: "record" },
  achievement_rules: { created_by: "record", disabled_by: "record" },
  achievement_types: { created_by: "record", archived_by: "record" },
  agent_activation_events: { actor_user_id: "record", actor: "record" },
  agent_admin_teams: { created_by: "record" },
  agent_admins: { user_id: "asked", created_by: "record" },
  agent_api_connections: { enabled_by_user_id: "record" },
  agent_caller_limits: { user_id: "asked", created_by: "record" },
  agent_github_settings: { updated_by: "record" },
  agent_handoffs: { asked_by_user_id: "record" },
  agent_identities: { created_by: "record", revoked_by: "record" },
  agent_mcp_server_settings: {
    state_by_user_id: "record",
    blocked_by_user_id: "record",
  },
  agent_releases: { created_by: "record", approved_by: "record" },
  agent_usage: { updated_by: "record" },
  agent_usage_targets: { user_id: "asked", created_by: "record" },
  agent_versions: { created_by: "record" },
  agent_waits: { asked_by_id: "ends" },
  agent_workspace_mcp_server_tools: { changed_by_user_id: "record" },
  agent_workspace_mcp_servers: { added_by_user_id: "record" },
  agent_workspace_mcp_servers_off: { turned_off_by_user_id: "record" },
  agents: {
    emergency_stopped_by: "record",
    created_by: "record",
    deleted_by: "record",
  },
  api_connection_keys: { set_by_user_id: "team" },
  api_connections: {
    rules_set_by_user_id: "team",
    created_by_user_id: "team",
  },
  // A personal key. An agent's key is the agent's.
  api_keys: { created_by_user_id: "ends" },
  // Judged as theirs as it goes out.
  assistant_drafts: { asked_by_user_id: "asked" },
  authz_decisions: { actor_user_id: "record" },
  auto_mode_allow_rules: { updated_by: "record" },
  catalog_repositories: {
    created_by: "record",
    updated_by: "record",
    removed_by: "record",
  },
  catalog_repository_github_apps: { pinned_by: "record", updated_by: "record" },
  channel_introductions: { inviter_slack_user_id: "record" },
  code_channels: { requested_by: "ends", requested_slack_user_id: "record" },
  conversation_calls: { requester_user_id: "record" },
  conversation_follow_ups: { asked_by_id: "ends", ended_by_user_id: "record" },
  // Whoever may hide a conversation answers it, whether its asker is here.
  conversation_hide_requests: {
    requested_by_user_id: "team",
    settled_by_user_id: "record",
  },
  conversation_inputs: { requester_id: "record" },
  conversation_turn_permits: { requester_user_id: "ends" },
  conversation_turn_queue: { requester_id: "ends" },
  conversation_turns: { requester_id: "ends" },
  conversations: {
    person_user_id: "asked",
    records_deleted_by_user_id: "record",
  },
  credential_bindings: { bound_by: "record" },
  egress_allow_request_agents: { requested_by_user_id: "ends" },
  egress_allow_request_co_askers: { user_id: "ends" },
  egress_allow_requests: { decided_by_user_id: "record" },
  egress_bundle_entries: { created_by_user_id: "record" },
  egress_bundles: { created_by_user_id: "record" },
  egress_requests: { requester_id: "record" },
  extension_attachments: { created_by: "record" },
  extension_bundles: {
    registered_by: "record",
    reviewed_by: "record",
    archived_by: "record",
  },
  // A setup in a browser: it is the person's, signed in, who finishes it.
  github_app_manifest_states: { actor_user_id: "asked" },
  github_apps: { created_by: "record", deleted_by: "record" },
  github_installation_links: { connected_by: "team" },
  github_installation_states: { actor_user_id: "asked" },
  github_packages_settings: { updated_by: "record" },
  github_workspace_settings: { updated_by: "record" },
  // The owners were told of it either way.
  held_address_notices: { user_id: "record" },
  hidden_conversations: {
    hidden_by_user_id: "record",
    delete_by_user_id: "record",
  },
  invites: { invited_by: "ends" },
  launch_plans: { decided_by: "record" },
  linked_accounts: { user_id: "ends", external_user_id: "ends" },
  login_directories: { connected_by: "record" },
  // What the company says of them, which may turn them on again.
  login_directory_people: { user_id: "record" },
  login_methods: { user_id: "asked", deleted_by: "record" },
  login_providers: { created_by: "record", deleted_by: "record" },
  login_settings: { emergency_admin_user_id: "asked" },
  lost_checkpoint_notices: { closed_by: "record" },
  mcp_account_asks: {
    requester_user_id: "asked",
    requester_slack_user_id: "asked",
  },
  mcp_connection_waits: { requester_user_id: "ends" },
  // What is left to tell the service of a connection that is gone.
  mcp_token_revocations: {
    member_user_id: "record",
    connected_by_user_id: "record",
  },
  member_team_members: { user_id: "asked", added_by: "record" },
  member_teams: { created_by: "record" },
  memberships: { user_id: "asked", disabled_by: "record" },
  memory_documents: { subject_user_id: "asked", personal_subjects: "record" },
  // Their own folder, whose files are deleted DEPARTED_MEMORY_KEPT_DAYS on.
  memory_folders: { user_id: "asked" },
  memory_moves: { moved_by: "record" },
  memory_revisions: { author_user_id: "record", erased_by: "record" },
  message_files: { user_id: "asked" },
  model_calls: { requester_user_id: "record" },
  package_alerts: { resolved_by_user_id: "record" },
  package_allowances: { allowed_by_user_id: "record" },
  password_resets: { user_id: "asked", issued_by: "record" },
  pending_requests: { answered_by: "record" },
  // Each run asks; one whose person may not use the assistant pauses.
  person_routines: { user_id: "asked" },
  provider_connections: { disabled_by: "record", created_by: "record" },
  push_intents: { actor: "record" },
  push_requests: { requested_by: "record", decided_by: "record" },
  receipts: { actor: "record" },
  routine_cards: { decided_by_user_id: "record" },
  routine_proposals: { started_by_user_id: "record" },
  // What they asked for by it ends as their turn does.
  routine_runs: { continued_by_user_id: "record" },
  // Each run in a team's talk asks; one whose person may not write there stops.
  routines: {
    created_by_user_id: "team",
    instructions_by_user_id: "team",
    talk_by_user_id: "asked",
  },
  secret_values: { updated_by: "team" },
  session_achievements: { reviewed_by: "record" },
  session_carried_turns: { asked_by: "record" },
  session_cleanups: { restored_by_user_id: "record" },
  session_ending_notices: { user_id: "asked" },
  session_forks: { requested_by: "record" },
  session_links: { created_by: "record" },
  session_own_work: { requester_user_id: "asked" },
  session_posts: { requester_user_id: "record" },
  session_pushes: { actor: "record" },
  session_share_targets: { user_id: "asked", added_by: "record" },
  session_shares: { updated_by: "record" },
  // Anybody's words take on what a person stopped (session-rest.ts).
  session_stops: {
    by_user_id: "record",
    asked_by: "record",
    held_by: "record",
  },
  // One seen by its person alone is frozen until they are enabled again; a
  // shared one goes on.
  sessions: {
    created_by_user_id: "ends",
    requester_id: "ends",
    personal_subjects: "record",
  },
  skill_default_installs: { set_by: "record" },
  skill_git_sources: {
    auto_approve_requested_by: "record",
    auto_approve_consented_by: "record",
    created_by: "record",
  },
  skill_repositories: { created_by: "record", removed_by: "record" },
  skill_repository_skills: { enabled_by: "record", acknowledged_by: "record" },
  // What Slack says of the account, which its deactivation is told by.
  slack_account_states: { slack_user_id: "record" },
  slack_apps: {
    approval_started_by: "record",
    approved_by: "record",
    created_by: "record",
  },
  slack_config_tokens: {
    issuer_user_id: "team",
    previous_issuer_user_id: "team",
    deleted_by: "record",
  },
  slack_finish_tells: { slack_user_id: "asked" },
  slack_inbound_events: { author_user_id: "record" },
  slack_install_states: { actor_user_id: "asked" },
  slack_installations: { connected_by: "team" },
  slack_member_notices: { user_id: "asked", slack_user_id: "asked" },
  slack_outbox: { slack_user_id: "asked" },
  slack_people_kinds: { slack_user_id: "record" },
  slack_uninstall_purges: { booked_by_user_id: "record" },
  surface_bindings: {
    emergency_stopped_by: "record",
    listen_changed_by: "record",
    created_by: "record",
  },
  system_notices: { user_id: "asked" },
  task_proposal_skips: { user_id: "asked" },
  task_proposals: { started_by_user_id: "record" },
  thread_personal_sessions: { requester_user_id: "asked" },
  tool_call_audits: {
    actor_user_id: "record",
    requester_id: "record",
    answered_by: "record",
  },
  turns: { actor_id: "record", requester_id: "ends" },
  // What the list of members says of them, in or not.
  unlinked_members: { user_id: "record" },
  // Deleted DEPARTED_MEMORY_KEPT_DAYS on, like the marks of what they saw.
  user_photos: { user_id: "asked" },
  // Who turned the account off, and whose account took its address.
  users: { disabled_by: "record", succeeded_by: "record" },
  view_marks: { user_id: "asked" },
  web_sessions: { user_id: "ends" },
  // Whose addresses the assistant may read: asked in a session of theirs.
  web_addresses: { person_id: "asked" },
  // A person's own connection. An agent's and the workspace's are the team's.
  workspace_mcp_connections: {
    pending_started_by_user_id: "ends",
    connected_by_user_id: "ends",
  },
  workspace_mcp_servers: { created_by_user_id: "team", deleted_by: "record" },
  workspace_permission_policies: { changed_by: "record" },
  workspaces: { primary_owner_user_id: "asked" },
};
