import { z } from "zod";
import {
  receiptActorSchema,
  resourceRefSchema,
} from "../access-control/authorization.ts";
import { GITHUB_POLICY_SOURCE_VALUES } from "../agents/agents.ts";
import type { EffectiveGitHubPolicy } from "../github/policy.ts";
import {
  apiErrorCodeSchema,
  receiptIdSchema,
  requestIdSchema,
  revisionSchema,
  sessionIdSchema,
  timestampSchema,
  turnIdSchema,
  userIdSchema,
  workspaceIdSchema,
} from "../shared/index.ts";

export const RECEIPT_STATUS_VALUES = [
  "accepted",
  "succeeded",
  "failed",
  "unknown",
] as const;
export const RECEIPT_OPERATION_VALUES = [
  "create_session",
  "append_message",
  "answer",
  "interrupt",
  "pause",
  // The owner's ordinary close, distinct from terminate and from an
  // operator's recovery close (recovery_decision).
  "close",
  "terminate",
  "resume",
  "recovery_decision",
  // The operator's execution revocation; written on the session
  // owner's receipt list so the owner sees why the session stopped.
  "revoke_execution",
  // Account recovery: a one-time link issued and the password set
  // from it, and an owner added or restored from a setup link when no live
  // owner remained.
  "issue_password_reset",
  "reset_password",
  "recover_owner",
  // The first owner and workspace made from a setup link: the workspace's
  // first receipt, naming the link.
  "bootstrap_owner",
  // The same two, written while the role was called owner. Kept so those rows
  // still read; nothing writes them any more.
  "recover_admin",
  "bootstrap_admin",
  // Who the workspace's primary owner is, when no bootstrap or recovery
  // receipt says it. The upgrade that added the role writes one.
  "set_primary_owner",
  // The primary owner handing the role to another owner.
  "transfer_primary_owner",
  // An account's password sign-in locked by its failed guesses: once per
  // window, on each workspace the account is a live member of.
  "lock_login",
  // An owner taking over a session whose requester was offboarded.
  "takeover",
  // A person linking or unlinking their own Slack account.
  "link_account",
  "unlink_account",
  // Invites and roles.
  "invite_member",
  "accept_invite",
  "revoke_invite",
  "change_member_role",
  // Turning a membership or a whole account off and back on.
  "disable_member",
  "enable_member",
  "disable_user",
  "enable_user",
  // Signing in and personal API keys turned off, and on again, for someone the
  // workspace cannot do without.
  "block_member",
  "unblock_member",
  // What was left of a disabled person's access, ended by the server later.
  "finish_disable_member",
  // One of a person's Slack accounts was deactivated while another is not.
  "note_slack_deactivation",
  // Their company account is theirs no more: its word ends nothing for them.
  "unlink_company_account",
  // Their personal memory, deleted some time after they were disabled.
  "delete_departed_memory",
  // What telling a service to revoke a connection's token came to, and an
  // owner saying they cut off by hand what it could not.
  "revoke_mcp_token",
  "confirm_mcp_token_revoked",
  "create_agent",
  "update_agent",
  "save_agent_settings",
  // No longer written: the name `save_agent_settings` had, on receipts from
  // before.
  "create_agent_release",
  "activate_agent",
  // The agent's delete: the row is kept, its keys and Slack links revoked.
  "delete_agent",
  // Issuing and revoking an API key from the web or the API.
  "create_api_key",
  "revoke_api_key",
  // Teams and who administers an agent. Adding a member writes its
  // receipt on that member, so it is also their notice of the change.
  "create_team",
  "rename_team",
  "set_team_managing_channel",
  "delete_team",
  "add_team_member",
  "remove_team_member",
  "set_team_member_role",
  "set_agent_managing_team",
  // Someone said that the agent's API keys from before its managing team
  // changed stay in use.
  "keep_agent_api_keys",
  // A team's monthly budget limit, set, changed or taken off.
  "set_team_budget_limit",
  // An agent's monthly budget limit, set, changed or taken off.
  "set_agent_budget_limit",
  // Who may use an agent: its scope and teams.
  "set_agent_usage",
  // What a caller may do through an agent, per caller target.
  "set_agent_caller_limits",
  // The workspace's two agent access settings (agent-rbac (c)).
  "set_agent_access_settings",
  // A person named agent manager, or no longer one.
  "add_agent_manager",
  "remove_agent_manager",
  // A team added to an agent, or taken off, whose team managers manage it.
  "add_additional_team",
  "remove_additional_team",
  // A manager named, by an owner, for an agent no one managed.
  "assign_agent_manager",
  // The same, person or team alike, written before those names. Kept so those
  // rows still read; nothing writes them any more.
  "add_agent_admin",
  "remove_agent_admin",
  "assign_ownerless_agent_admin",
  // Binding a credential name to an agent and taking it off.
  "bind_credential",
  "unbind_credential",
  // Pinning an agent to its Slack app and bot, and taking that back.
  "link_agent_identity",
  "revoke_agent_identity",
  // Setting how an agent answers in one Slack channel or its DMs.
  "set_surface_binding",
  "request_surface_binding",
  "resolve_surface_binding",
  // Changing who sees a session.
  "share_session",
  // A push request, a human's decision on one (or a refused attempt at
  // either), and the platform's push of an approved one.
  "request_push",
  "resolve_push",
  // `resolve_push` in receipts written before the rename.
  "decide_push",
  "push",
  "open_pull_request",
  "update_pull_request",
  "comment_pull_request",
  "close_pull_request",
  "reopen_pull_request",
  "merge_pull_request",
  // A remote MCP exchange the egress proxy refused for the agent's
  // credential: unbound, not for this workspace, or moved in the catalog.
  "call_mcp",
  // A Slack secret set, replaced or deleted through the API; the receipt
  // names its purpose and last four characters, never the value.
  "set_slack_secret",
  "delete_slack_secret",
  // A Slack app deleted through the API: what it closed in Werft and how
  // the Slack side's cleanup went, never a token.
  "delete_slack_app",
  // An owner's try at the Slack side of a delete that stopped, and what it
  // came to.
  "recheck_slack_app_delete",
  // An owner's making a Slack app again in place of one whose creation was
  // cut short, and how it ended.
  "recreate_slack_app",
  // The workspace's own Slack app installed to send notices, or that ended;
  // members' linked accounts stay either way.
  "install_slack_system_app",
  "disconnect_slack_system_app",
  // A person sent to Slack to approve an agent's app, and one who came back
  // with it approved: the scopes asked for or granted, never the install
  // state or the token.
  "start_slack_app_approval",
  "approve_slack_app",
  // The workspace's GitHub App registered, replaced or removed; the receipt
  // names the App id, never the key.
  "set_github_app",
  "delete_github_app",
  // A GitHub token issued afresh for a session's work, or refused before it;
  // or issued for a new release's read of its instruction file (purpose
  // release_instructions, on the workspace).
  "mint_github_token",
  "set_github_ceiling",
  // How the workspace's pull request bodies are laid out; the receipt keeps a
  // template's hash and size, never its text.
  "set_github_pull_request_settings",
  "set_agent_pull_request_settings",
  // A GitHub App repository added to the catalog from the console, its
  // default branch changed, removed, or seeded.
  // Console adds and removes are gone; their receipts stay readable.
  "add_repository",
  "set_repository_branch",
  "remove_repository",
  "import_repository",
  // A provider connection or remote MCP server brought in by a settings
  // document; the receipt names references, never a value.
  "import_connection",
  "import_mcp_server",
  // The console's writes to the same rows: made with a value the owner
  // typed, a value replaced, disabled for good, an MCP server's workspaces.
  // A PAT or public repository reuses add_repository and remove_repository.
  "create_connection",
  "create_mcp_server",
  "set_settings_credential",
  "set_connection_auto_mode",
  "set_connection_models",
  // One model's charge an operator set: the model, the new value and the
  // one it replaced.
  "set_connection_model_billing",
  "disable_connection",
  "enable_connection",
  // An owner ended the stop a provider's refusal of the key put on the
  // agents' own calls.
  "retry_connection",
  "disable_mcp_server",
  "set_mcp_server_workspaces",
  // An agent's pick resolved a GitHub App repository to a new catalog row.
  "resolve_repository",
  // An agent's GitHub switch turned on or off.
  "set_agent_github",
  // An agent's MCP settings saved; names only, never a credential value.
  "set_agent_mcp",
  // The workspace MCP servers an agent turned on: their ids and names before
  // and after.
  "set_agent_workspace_mcp",
  // The tools of one workspace MCP server an agent blocked: names before and
  // after.
  "set_agent_workspace_mcp_tools",
  // A catalog repository pinned to a GitHub App connection by a pick or an
  // owner.
  "set_repository_github_app",
  "review_pull_request",
  "dispatch_workflow",
  "rerun_workflow",
  // A comment on GitHub that called an agent, and what came of it: who wrote
  // it by GitHub's number, and where; never what it says.
  "github_mention",
  // The agent's answer to such a comment, posted where it was written or
  // refused; never what it says.
  "answer_comment",
  // A session's agent attaching another repository mid-session.
  "attach_repository",
  // The workspace's GitHub Packages bot token and package allowlist; the
  // receipt names the token's last four characters, never the value.
  "set_github_packages_token",
  "delete_github_packages_token",
  "set_github_packages_allowlist",
  // One GitHub Packages request through the egress proxy, allowed or refused.
  "fetch_github_package",
  // A public registry download held back because its release is too new.
  "fetch_package",
  // Achievement rules: ids and versions only, never a definition's text.
  "create_achievement_category",
  "update_achievement_category",
  "archive_achievement_category",
  "create_achievement_type",
  "update_achievement_type",
  "archive_achievement_type",
  "create_achievement_rule",
  "update_achievement_rule",
  "disable_achievement_rule",
  "enable_achievement_rule",
  "set_achievement_judge",
  // A workspace's WebFetch host check turned on or off.
  "set_web_fetch_preflight",
  // A workspace's WebSearch switch or its domain list changed.
  "set_web_search",
  // One agent's WebSearch turned off or back on; the result holds the value
  // before and after.
  "set_agent_web_search",
  // An agent's values of the engine's own tools; the result holds each one
  // that changed, before and after.
  "set_agent_builtin_tools",
  // A workspace's or one agent's reading of unlisted public addresses turned
  // on or off; the result holds the value before and after.
  "set_public_web_read",
  "set_agent_public_web_read",
  // A rule an owner wrote for auto mode, of the workspace or of one agent; the
  // result holds its text before and after.
  "add_auto_mode_allow_rule",
  "edit_auto_mode_allow_rule",
  "delete_auto_mode_allow_rule",
  // An agent's overnight digest of its routines turned on or off, or its
  // hours changed; the result holds the setting before and after.
  "set_agent_routine_digest",
  // Whether a workspace's new agents start with the public package registries
  // on, changed; the result holds the value before and after.
  "set_new_agent_packages",
  // The GitHub step of the workspace's first steps left out for every owner,
  // or put back; the result holds the value before and after.
  "set_github_setup_skipped",
  // How a workspace's agents read Slack channels, changed; the result holds
  // the values before and after.
  "set_channel_reading",
  // What agents may do in Slack channels shared with another organization,
  // changed; the result holds the values before and after.
  "set_shared_channels",
  // One agent's search of public channels turned off or back on; the result
  // holds the value before and after.
  "set_agent_channel_search",
  // A workspace's review of every personal MCP result turned on or off.
  "set_personal_mcp_review_all",
  // A workspace's name changed; the result holds the name before and after.
  "rename_workspace",
  "set_workspace_permissions",
  // An agent's memory setting, or its workspace's ceiling, changed; the
  // result holds the value before and after.
  "set_agent_memory_access",
  "set_memory_ceiling",
  // An agent's one-to-one conversations turned on or off; the result holds
  // the value before and after and the DM turns the turning off ended.
  "set_agent_dm_enabled",
  // A workspace's audit retention changed; the result holds both values.
  "set_audit_retention",
  // Whether audit reads leave out what people wrote in Slack; the result
  // holds the value before and after.
  "set_audit_slack_text",
  // How long a workspace keeps its sessions' outputs; the result holds the
  // days before and after, null for no end, and how many ends a null took off.
  "set_output_retention",
  "rejudge_session",
  "review_achievement",
  // User variables (E-41). Names, kinds and versions only: a value is never
  // written, and a plain variable's session record keeps a keyed hash.
  "set_env_variable",
  "delete_env_variable",
  "set_env_variable_grants",
  "resolve_session_env",
  "reject_session_env",
  // Saved engine rules (run rules), which nothing reads or writes any more:
  // kept so the receipts written while they applied still parse.
  "resolve_session_engine_settings",
  "set_workspace_engine_settings",
  "set_agent_engine_settings",
  // Skill-only extension bundles. Names, digests and review states
  // only; a bundle's files are never written to a receipt.
  "register_extension",
  "approve_extension",
  "attach_extension",
  "detach_extension",
  "archive_extension",
  // A skill's current version moved one step back, by one workspace owner.
  "revert_extension",
  // A Git skill's sync paused or turned back on, or its auto-approve
  // requested, consented to or turned off.
  "update_extension_sync",
  // A skill repository registered (or brought back after a removal),
  // removed, pointed at another ref, or read with the App installation that
  // covers it: its GitHub id, ref and commit, never a file's content.
  "register_skill_repository",
  "remove_skill_repository",
  "update_skill_repository_ref",
  "update_skill_repository_access",
  // A skill of a registered repository switched on or off (`action`): the
  // repository, the directory and its name, never a file's content.
  "set_skill_repository_switch",
  // A repository skill's update notice acknowledged by a manager: the
  // versions and commits it spans, never a file's content.
  "acknowledge_skill_repository_notice",
  // Sign-in providers, by the owner. Field names and counts only: never a
  // client secret, and of a stored one the last four characters.
  "create_login_provider",
  "update_login_provider",
  "refresh_login_provider_discovery",
  "set_login_provider_secret",
  "test_login_provider",
  "enable_login_provider",
  "disable_login_provider",
  "delete_login_provider",
  // Following a provider: whom it turns off is turned off here. Agreeing to
  // turn off those it had turned off before is `confirm`.
  "connect_login_directory",
  "confirm_login_directory",
  "disconnect_login_directory",
  // A person's own ways to sign in. The issuer and the method's id; never
  // the subject or an address.
  "link_login_method",
  "unlink_login_method",
  // A person changing their own display name; the name before and after.
  "rename_self",
  // Who may sign in with a password. Counts only.
  "set_password_login",
  // Of earlier releases, which named an emergency login holder apart.
  "set_emergency_admin",
  // How long a sign-in and each kind of API key may live at most, for the
  // whole installation: every kind's days before and after.
  "set_credential_lifetimes",
  // Keys of a workspace that had no expiry given one 30 days out by an
  // owner: how many of each kind, and that expiry.
  "apply_credential_lifetimes",
  // The Slack events address for the whole installation: the address saved
  // and the one before it.
  "update_slack_settings",
  // The GitHub webhook address for the whole installation: the address saved
  // and the one before it. What GitHub said to each App is in no receipt.
  "update_github_webhook_settings",
  // Installation settings by key: each changed key's value and the one
  // before it.
  "update_installation_config",
  // Where the server's own logs, metrics and traces go: the destination, its
  // address or site and the signals, before and after, and whether the key
  // changed. Never the key or any part of it.
  "connect_monitoring",
  "disconnect_monitoring",
  // A conversation runtime's bearer taken back by an owner: the token's id
  // and seat and the turns it held. Never its text or its hash.
  "revoke_conversation_runtime_token",
  // A token taken back and now forgotten: its id and seat.
  "delete_conversation_runtime_token",
  // A runtime enrolled, and a Kubernetes one removed after a day without
  // asking: the token's id and seat. No person acted.
  "enroll_conversation_runtime_token",
  "expire_conversation_runtime_token",
  // A workspace's remote MCP servers. The server's id and name and the
  // connection's generation; of a static token the last four characters.
  "create_workspace_mcp_server",
  "delete_workspace_mcp_server",
  "set_workspace_mcp_credential",
  "create_api_connection",
  // The methods a connection's key goes with: before and after.
  "update_api_connection",
  "set_api_connection_key",
  "set_agent_api_connection",
  "delete_api_connection",
  "connect_workspace_mcp_server",
  "disconnect_workspace_mcp_server",
  // A workspace MCP server's tool default and an owner's word by tool, before
  // and after; or how many of a person's own tools they turned on.
  "set_workspace_mcp_tools",
  // What a workspace MCP server's tools, read again, were found to have changed
  // in, and which it turned off; of a person's own connection, how many.
  "read_workspace_mcp_tools",
  // Whether an agent created from now on starts with a workspace MCP server
  // on, or with a skill attached: before and after.
  "set_workspace_mcp_default_install",
  "set_skill_default_install",
  // The kinds of sign-in a workspace MCP server takes, before and after, and
  // how many connections the change disconnected.
  "set_workspace_mcp_accepted_auth_kinds",
  // Whose connections a workspace MCP server takes, before and after, and how
  // many connections the change disconnected.
  "set_workspace_mcp_connection_layers",
  // The folder an account of a workspace MCP server has new files go to, its
  // id and name before and after; null for none.
  "set_mcp_default_folder",
  // An allowed address added to or removed from a workspace: the row's id,
  // host:port, scope (the workspace or one agent), its network and whether
  // the person acknowledged an internal-network address.
  "allow_egress_destination",
  "remove_egress_destination",
  // An agent's manager asked to allow a host:port the agent was refused: the
  // request, the agent, whether it opened the request or joined the open
  // one, and the recorded refusals it was asked on.
  "request_egress_destination",
  // An owner allowed (with the scope and the allowed addresses'
  // ids) or returned (with the reason) a request; `all_open` when returned
  // with every other open request at once.
  "decide_egress_request",
  // No longer written; kept to read the receipts of older releases. An
  // attempt's egress token asked about or bound from a second source address
  // and revoked for the rest of the attempt. The attempt, why (`source_address_changed`) and where (`via`:
  // `forward` with the host:port asked, or the worker's `start_bind`).
  "revoke_egress_token",
  // The installation's certificate authority for inspected HTTPS was made,
  // or one took over from another: their ids and fingerprints, nothing else.
  "create_egress_ca",
  "rotate_egress_ca",
  // An owner's delete of one channel conversation's records (engagements,
  // channel summary, buffer), from the operator CLI: counts only.
  "delete_conversation_records",
  // The bots an agent answers in Slack changed; the receipt names the agent,
  // the bot ids added and removed, and the list's size before and after.
  "set_slack_allowed_bots",
  // A workspace owner's approval of the Slack notice for one
  // agent's app, and its revoke: the Slack team, the notice version and the
  // approval rows, never the notice's text.
  "approve_slack_notice",
  "revoke_slack_notice",
  // One budget reservation of unknown end closed by the reconciler (by an
  // operator's command in an earlier release): the call, its account, what it
  // held and what it was charged.
  "resolve_unknown_budget",
  // The real usage of a call charged by estimate came late: what it was
  // charged, what the report says and the difference put on its account.
  "adjust_unknown_budget",
  // An agent's conversation switch changed: by a workspace owner in
  // the console, the operator CLI, or lowered to `off` when its notice
  // approval was revoked or stopped counting.
  "set_conversation_rollout",
  // An agent's speaking first turned on or off by a person in the console:
  // the state before and after, and the held messages an off dropped.
  "set_agent_proactive",
  // An emergency stop of an agent in one Slack channel: the binding, the
  // stopper's reason and how many sessions, turns and posts it stopped.
  "emergency_stop_surface_binding",
  // An emergency stop of the whole agent by one of its managers, and its end:
  // the reason, how many sessions, turns and posts it stopped, and on the
  // end the stop it ended.
  "emergency_stop_agent",
  "reenable_agent",
  // An emergency stop of the whole workspace by one of its owners, and its
  // end: the reason, how many sessions, turns and posts it stopped, and on
  // the end the receipt of the stop it ended.
  "emergency_stop_workspace",
  "reenable_workspace",
  // An attempt's call out refused by the egress authorizer while its
  // workspace is emergency-stopped, with no actor: the attempt and the route,
  // once per attempt.
  "refuse_egress",
  // A person's action on one file of an agent's memory folder: a file put
  // back to an earlier revision, deleted for good, or a held revision let
  // in. The file's id, revisions and body hashes, never its text or path. A
  // read gives the hashes to nobody, and the rest of any of these to who reads
  // the file.
  "revert_memory_file",
  "purge_memory_file",
  "release_memory_file",
  // A memory file put in a folder by a person, and back where it was: the
  // file's id, its last revision and the folder.
  "move_memory_file",
  "move_memory_file_back",
  // A memory file's text changed by a person, and lines of it deleted with
  // every other revision's text: the file's id, revisions and body hashes.
  "edit_memory_file",
  "delete_memory_file_lines",
  // An earlier revision's text erased by a person: the file's id and the
  // revision, nothing of what it said.
  "erase_memory_revision",
  // A deletion of agent memory the API carried out from its deletion record as
  // it started, with no actor: the record names no person. The file's id, the
  // kind of deletion and when it was first made, never its text or path.
  "delete_memory_again",
  // A session long unused deleted by the cleanup, with no actor: hidden and
  // kept whole until its purge time. The period, the times, how its notice
  // went and the admission state it was hidden in; no title or text.
  "delete_inactive_session",
  // That session brought back by an owner, as it was before: when it was
  // deleted and when restored.
  "restore_inactive_session",
  // A deleted session purged once its restore days ran out, with no actor:
  // the times and how many rows and objects went; no title or text.
  "purge_inactive_session",
  // A deleted session put back by the cleanup, with no actor, as its restore
  // days ran out with a push request or a recovery decision still open: the
  // reason, the times and the admission state it stayed in; no title or text.
  "defer_inactive_session",
  // A conversation a person hid or brought back: ids and times, never its
  // title or a word of it.
  "hide_conversation",
  "restore_conversation",
  // Written no more: up to v0.9.0 owners turned down requests to hide.
  "refuse_hide_request",
  // An owner's delete of a conversation, put off for its days and taken back
  // within them, and the delete carried out: the same, and counts.
  "schedule_conversation_deletion",
  "cancel_conversation_deletion",
  // By the installation itself: ids of the hidden conversations and a count.
  "release_conversation_deletions",
  "delete_conversation",
  // A routine made, stopped by a person, turned on again or deleted.
  "create_routine",
  "pause_routine",
  "resume_routine",
  "save_routine_instructions",
  // Its name, instructions or schedule saved: which of them changed, never
  // what they say.
  "edit_routine",
  // A run started by a person: the run, or why none opened.
  "run_routine",
  "delete_routine",
  // The public channels a look-around routine watches, changed by a person:
  // their ids before and after.
  "set_routine_channels",
  // A follow-up an agent set, cancelled by a person from the console: which
  // one and its conversation; never its note.
  "cancel_follow_up",
  // What an agent did for the person who asked, in its session or its
  // conversation: a wait it set, or work it handed to another agent. Which one,
  // and never its note, its title or a word of the work.
  "arm_wait",
  "hand_off_work",
  // A wait a session armed, turned off by a person from the console: which one
  // and its session; never its note.
  "cancel_wait",
  // What starting a session over ended, armed again by a person: a wait or a
  // follow-up, by id, and the one it is now; never its note.
  "rearm_wait",
  // A turn of a person, a Slack bot or an API key started in a look-around
  // run's session, so the session no longer only reads: the routine, the turn
  // and who asked for it by kind.
  "interject_look_around",
  // A session's work stopped as its Slack code channel was archived, with no
  // actor: whoever archived it did not ask for a stop they may make. The turn
  // cut, how much went with it, and the Slack user who archived the channel,
  // null where Slack named no one.
  "stop_archived_code_channel",
  // Slack never archived the code channel of a deleted conversation, which
  // stays as it is: the row's id and Slack's code. One it did leaves none.
  "archive_deleted_code_channel",
  // A refused package version an owner let in, with why it was refused and
  // until when it is let in, and that taken back before it ran out.
  "allow_package",
  "end_package_allowance",
  // An owner's word that what a malicious version could have read was
  // replaced: the version and its advisory.
  "resolve_package_alert",
] as const;
/**
 * Receipts that settle on the observed absence of the execution they asked
 * to kill, and go `unknown` when that is not observed in time. A session
 * cannot be bound again while either is open (terminate stops dispatch, a
 * revocation blocks it), so the session identifies the execution.
 */
export const KILL_RECEIPT_OPERATIONS = [
  "terminate",
  "revoke_execution",
] as const satisfies readonly (typeof RECEIPT_OPERATION_VALUES)[number][];

export const receiptStatusSchema = z.enum(RECEIPT_STATUS_VALUES);
export const receiptOperationSchema = z.enum(RECEIPT_OPERATION_VALUES);
/**
 * The receipts the GitHub gate and the work service write for one session,
 * refused ones included. The session's refusal list and the readers in the
 * database take their operations from here.
 */
export const GITHUB_GATE_RECEIPT_OPERATION_VALUES = [
  "mint_github_token",
  "dispatch_workflow",
  "rerun_workflow",
  "review_pull_request",
  "merge_pull_request",
] as const satisfies readonly ReceiptOperation[];
// The alpha shape, unchanged: every session operation still answers with
// exactly these three fields.
// Strict on both sides, so a target can only ever be one of the two: a value
// carrying both shapes would otherwise match the session branch and have its
// resource fields silently stripped. It also matches what the generated
// OpenAPI already promised (`additionalProperties: false`).
export const receiptSessionTargetSchema = z
  .object({
    session_id: sessionIdSchema,
    turn_id: turnIdSchema.nullable(),
    request_id: requestIdSchema.nullable(),
  })
  .strict();
// Mutations outside a session — invites, agents, releases, dispatches, memory,
// routines — name their resource instead.
export const receiptResourceTargetSchema = z
  .object({
    resource: resourceRefSchema,
    workspace_id: workspaceIdSchema.nullable(),
  })
  .strict();
// A user is not a grantable resource, so it has its own variant instead of a
// resource kind.
export const receiptUserTargetSchema = z
  .object({
    user_id: userIdSchema,
    workspace_id: workspaceIdSchema,
  })
  .strict();
export const receiptTargetSchema = z.union([
  receiptSessionTargetSchema,
  receiptResourceTargetSchema,
  receiptUserTargetSchema,
]);
export const receiptErrorSchema = z.object({
  code: apiErrorCodeSchema,
  message: z.string().min(1),
});
export const receiptSchema = z.object({
  id: receiptIdSchema,
  operation: receiptOperationSchema,
  target_ref: receiptTargetSchema,
  // Who asked for this. Legacy alpha rows have no actor to report.
  actor: receiptActorSchema.optional(),
  status: receiptStatusSchema,
  // Input receipts keep the acceptance response for good, because a retry with
  // the same Idempotency-Key replays exactly that body. Every writer that
  // settles one — finalize, execution gone, terminate, recovery decisions —
  // changes `status` and `error` only.
  result: z.unknown().nullable().meta({
    description:
      "For create_session and append_message: the acceptance response exactly as first returned, never rewritten; its receipt_status and status are acceptance-time values. The current outcome is this receipt's status and error; the turn's result is read from GET /v1/sessions/{session_id}/turns/{turn_id} using target_ref. For interrupt: `{turn_id, terminal, no_op}` once settled, where `no_op: true` means the turn reached `terminal` on its own and the interrupt did nothing.",
  }),
  error: receiptErrorSchema.nullable(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
// A reader may meet an operation a newer replica wrote while versions run
// mixed, so the single-receipt read carries the name as stored instead of
// failing the whole response. Writers keep the strict `receiptSchema`.
export const receiptReadSchema = receiptSchema.extend({
  operation: z.string().min(1).meta({
    description:
      "What the receipt records. Known values are listed by the write side, but a newer server may return a value this version does not know: show it as is.",
  }),
  // The same for the kind of thing the command was on.
  target_ref: z.union([
    receiptSessionTargetSchema,
    receiptResourceTargetSchema.extend({
      resource: resourceRefSchema.extend({
        kind: z.string().min(1).meta({
          description:
            "What kind of thing the command was on. Known values are listed by the write side, but a newer server may return a value this version does not know: show it as is.",
        }),
      }),
    }),
    receiptUserTargetSchema,
  ]),
  // And for a stored error code: an older server's, since removed, or a
  // newer one's.
  error: z
    .object({
      code: z.string().min(1).meta({
        description:
          "Known values are the API error codes, but a receipt an older or newer server stored may carry one this version does not list: show it as is.",
      }),
      message: z.string().min(1),
    })
    .nullable(),
});
export const getReceiptResponseSchema = receiptReadSchema;
// One receipt of a list. The list is picked by operations this version knows,
// but one stored code it does not list must not fail the others with it.
export const receiptListItemSchema = receiptSchema.extend({
  error: receiptReadSchema.shape.error,
});

export const receiptAcceptedResponseSchema = z.object({
  receipt_id: receiptIdSchema,
  receipt_status: receiptStatusSchema,
});

/**
 * What the receipt of a session's GitHub work adds to `agent_release_id`:
 * the policy that decided, which under an `agent` session is not the
 * release. Absent on receipts from before, which read as `release`.
 */
export const githubPolicyReceiptFieldsSchema = z.object({
  policy_source: z.enum(GITHUB_POLICY_SOURCE_VALUES).optional(),
  agent_settings_revision: z.number().int().nullable().optional(),
  workspace_ceiling_revision: z.number().int().nullable().optional(),
});
export type GitHubPolicyReceiptFields = z.infer<
  typeof githubPolicyReceiptFieldsSchema
>;

export function githubPolicyReceiptFields(
  policy: EffectiveGitHubPolicy,
  ceilingRevision: number,
): GitHubPolicyReceiptFields {
  return {
    policy_source: policy.source,
    agent_settings_revision: policy.agentSettingsRevision,
    workspace_ceiling_revision: ceilingRevision,
  };
}

export const terminateReceiptResultSchema = z.object({
  execution_gone: z.boolean(),
  checkpoint_revision: revisionSchema.nullable(),
  unconfirmed_turn_id: turnIdSchema.nullable(),
  // A kill removes the execution; whatever it already did outside (commits,
  // pushes, API calls) stays done. The receipt says so instead of letting
  // "succeeded" read as a rollback.
  external_effects_reverted: z.literal(false),
});

export type ReceiptStatus = z.infer<typeof receiptStatusSchema>;
export type ReceiptOperation = z.infer<typeof receiptOperationSchema>;
export type ReceiptSessionTarget = z.infer<typeof receiptSessionTargetSchema>;
export type ReceiptResourceTarget = z.infer<typeof receiptResourceTargetSchema>;
export type ReceiptTarget = z.infer<typeof receiptTargetSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type ReceiptRead = z.infer<typeof receiptReadSchema>;
export type ReceiptListItem = z.infer<typeof receiptListItemSchema>;
export type ReceiptAcceptedResponse = z.infer<
  typeof receiptAcceptedResponseSchema
>;
export type TerminateReceiptResult = z.infer<
  typeof terminateReceiptResultSchema
>;
