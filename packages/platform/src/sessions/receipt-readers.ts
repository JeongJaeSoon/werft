import {
  type AuthorizationAction,
  actionAppliesTo,
  type ReceiptOperation,
  type ReceiptRead,
  type ResourceKind,
} from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import { WORKSPACE_MCP_WORKSPACE_REF } from "../extensions/ports/workspace-mcp-store.ts";
import { onAnothersKey } from "./receipt-agent-refs.ts";

/** What a receipt is on, of either kind its `target_ref` has. */
type TargetKind = ResourceKind | "person_routine";
type Target = { kind: string; id: string };
type Resource = { kind: ResourceKind; id: string };

/** One receipt and one reader, as a judge is asked of them. */
type Reading = {
  receipt: ReceiptRead;
  target: Target;
  /** The signed-in person; null for a key, whoever made it. */
  person: string | null;
  workspaceId: string;
  /** The reader is who did what the receipt records. */
  did: boolean;
  /** The agent of the routine the receipt is on. */
  routineAgent: string | null;
  allows(action: AuthorizationAction, on: Resource): Promise<boolean>;
};

type Judge = (reading: Reading) => boolean | Promise<boolean>;
type Readers = { readonly [K in TargetKind]?: Judge };

const resultOf = ({ receipt: { result } }: Reading) =>
  typeof result === "object" && result !== null && !Array.isArray(result)
    ? (result as Record<string, unknown>)
    : null;
const same = (one: unknown, other: string | null) =>
  typeof one === "string" && one.toLowerCase() === other?.toLowerCase();

/** Who holds the action on the target, or on the workspace where it is asked there. */
const may =
  (action: AuthorizationAction): Judge =>
  ({ target, workspaceId, allows }) => {
    const on = target as Resource;
    return allows(
      action,
      actionAppliesTo(action, on.kind)
        ? on
        : { kind: "workspace", id: workspaceId },
    );
  };

const either =
  (...judges: Judge[]): Judge =>
  async (reading) => {
    for (const judge of judges) if (await judge(reading)) return true;
    return false;
  };

const whoDidIt: Judge = ({ did }) => did;
/** The signed-in person who did it: a key of theirs is not them. */
const thatPerson: Judge = ({ did, person }) => did && person !== null;
const personItIsOn: Judge = ({ target, person }) => same(target.id, person);
const personInResult: Judge = (reading) =>
  same(resultOf(reading)?.user_id, reading.person);

/**
 * Whose the thing in `result` is: an agent's, a person's, or the workspace's
 * own when it names neither. Null for a shape this does not know.
 */
function holderIn(result: Record<string, unknown> | null): Target | null {
  if (result === null) return null;
  const { agent_id: agentId, subject } = result;
  if (typeof agentId === "string") return { kind: "agent", id: agentId };
  if (agentId !== undefined && agentId !== null) return null;
  if (subject === undefined || subject === WORKSPACE_MCP_WORKSPACE_REF) {
    return { kind: "workspace", id: "" };
  }
  if (typeof subject === "string") {
    const [kind, id] = subject.split(":");
    return (kind === "agent" || kind === "user") && id ? { kind, id } : null;
  }
  // As receipts of earlier releases name the holder of an API connection's key.
  const { kind, agent_id: named } = (subject ?? {}) as Record<string, unknown>;
  if (typeof named === "string") return { kind: "agent", id: named };
  return kind === "workspace" ? { kind, id: "" } : null;
}

/** By whose it is. A person's own is theirs alone, whoever else asks. */
const byHolder =
  (actions: {
    workspace?: AuthorizationAction;
    agent?: AuthorizationAction;
    person?: true;
  }): Judge =>
  (reading) => {
    const holder = holderIn(resultOf(reading));
    if (holder?.kind === "user") {
      return actions.person === true && same(holder.id, reading.person);
    }
    const action = holder && actions[holder.kind as "workspace" | "agent"];
    return action
      ? may(action)({
          ...reading,
          target: holder.kind === "agent" ? holder : reading.target,
        })
      : false;
  };

const readsRoutine: Judge = ({ allows, routineAgent: id }) =>
  id !== null && allows("agent.read", { kind: "agent", id });

/** A repository's setting, or a model connection's. */
const readsItsSetting: Judge = (reading) =>
  may(
    typeof resultOf(reading)?.repository_id === "string"
      ? "workspace.manage"
      : "installation.settings.manage",
  )(reading);

/** An agent's key as the agent's list of them, a person's as the members' screen. */
const readsApiKey: Judge = (reading) => {
  const agentId = resultOf(reading)?.agent_id;
  if (typeof agentId === "string") {
    return reading.allows("api_key.manage", { kind: "agent", id: agentId });
  }
  return (
    !onAnothersKey(reading.receipt, reading.person) ||
    may("member.manage")(reading)
  );
};

const onSession = { session: may("session.read") };
const onAgent = { agent: may("agent.settings_read") };
const onRoutine = { routine: readsRoutine };
const ofWorkspace = { workspace: may("workspace.manage") };
const ofInstallation = { workspace: may("installation.settings.manage") };
const mcpConnection = (agent: AuthorizationAction): Readers => ({
  agent: may(agent),
  workspace: byHolder({ workspace: "workspace.manage", agent, person: true }),
});

/**
 * The workspace's tool rules, which say what they became, or the tools a person
 * turned on in their own connection, which says whose it is.
 */
const toolRulesOrOwnTools: Judge = (reading) => {
  const { subject, after } = resultOf(reading) ?? {};
  if (subject === undefined && after === undefined) return false;
  return byHolder({ workspace: "workspace.manage", person: true })(reading);
};

/** How a connection's token ended, which always says whose it was. */
const tokenEnding: Judge = (reading) =>
  resultOf(reading)?.subject !== undefined &&
  byHolder({
    workspace: "workspace.manage",
    agent: "workspace.manage",
    person: true,
  })(reading);

const read = <const O extends ReceiptOperation>(
  readers: Readers,
  ...operations: O[]
) =>
  Object.fromEntries(
    operations.map((operation) => [operation, readers]),
  ) as Record<O, Readers>;

/**
 * Who reads what a receipt holds, by what it is on: whoever sees that work, or
 * that setting, on its own screen. Every operation is in one group, so one in
 * none does not compile; a target its group does not name, or a `result` that
 * no longer says whose it is, is read by nobody. The table in
 * docs/architecture/permissions.md is this one for a person to read, and
 * `tests/receipt-readers.test.ts` holds the two together.
 */
export const RECEIPT_READERS: Record<ReceiptOperation, Readers> = {
  ...read(
    onSession,
    "answer",
    "interrupt",
    "pause",
    "close",
    "terminate",
    "resume",
    "recovery_decision",
    "revoke_execution",
    "share_session",
    "rejudge_session",
    "review_achievement",
    "push",
    "open_pull_request",
    "update_pull_request",
    "comment_pull_request",
    "answer_comment",
    "close_pull_request",
    "attach_repository",
    "call_mcp",
    "fetch_package",
    "fetch_github_package",
    "refuse_egress",
    "interject_look_around",
    "stop_archived_code_channel",
    "archive_deleted_code_channel",
    "delete_inactive_session",
    "restore_inactive_session",
    "purge_inactive_session",
    "defer_inactive_session",
    "hide_conversation",
    "restore_conversation",
    "schedule_conversation_deletion",
    "cancel_conversation_deletion",
    "delete_conversation",
    "rearm_wait",
  ),
  // One that failed before there was a session is on the agent or the workspace.
  ...read(
    {
      ...onSession,
      agent: either(whoDidIt, may("agent.settings_read")),
      workspace: whoDidIt,
    },
    "create_session",
    "append_message",
  ),
  // The GitHub gate also refuses what is no session's.
  ...read(
    { ...onSession, ...ofWorkspace },
    "merge_pull_request",
    "review_pull_request",
    "dispatch_workflow",
    "rerun_workflow",
    "mint_github_token",
  ),
  // On the agent it called, or the workspace, where it went to no session.
  ...read({ ...onSession, ...onAgent, ...ofWorkspace }, "github_mention"),
  ...read(
    { ...onSession, conversation: may("conversation.view") },
    "arm_wait",
    "hand_off_work",
  ),

  ...read(
    onAgent,
    "create_agent",
    "update_agent",
    "save_agent_settings",
    "create_agent_release",
    "activate_agent",
    "delete_agent",
    "set_agent_managing_team",
    "keep_agent_api_keys",
    "set_agent_budget_limit",
    "set_agent_usage",
    "set_agent_caller_limits",
    "add_agent_manager",
    "remove_agent_manager",
    "add_additional_team",
    "remove_additional_team",
    "assign_agent_manager",
    "link_agent_identity",
    "revoke_agent_identity",
    "start_slack_app_approval",
    "approve_slack_app",
    "set_agent_github",
    "set_agent_mcp",
    "set_agent_workspace_mcp",
    "set_agent_workspace_mcp_tools",
    "set_agent_builtin_tools",
    "set_agent_web_search",
    "set_agent_public_web_read",
    "set_agent_routine_digest",
    "set_agent_channel_search",
    "set_agent_memory_access",
    "set_agent_dm_enabled",
    "set_slack_allowed_bots",
    "set_conversation_rollout",
    "set_agent_proactive",
    "emergency_stop_agent",
    "reenable_agent",
    "revert_memory_file",
    "purge_memory_file",
    "release_memory_file",
    "move_memory_file",
    "move_memory_file_back",
    "edit_memory_file",
    "delete_memory_file_lines",
    "erase_memory_revision",
    "delete_memory_again",
    "cancel_follow_up",
    "cancel_wait",
  ),
  ...read(
    { ...onAgent, ...ofWorkspace },
    "add_auto_mode_allow_rule",
    "edit_auto_mode_allow_rule",
    "delete_auto_mode_allow_rule",
  ),
  ...read(
    { surface_binding: byHolder({ agent: "agent.settings_read" }) },
    "set_surface_binding",
    "request_surface_binding",
    "resolve_surface_binding",
    "emergency_stop_surface_binding",
  ),
  ...read(
    { ...onAgent, ...ofWorkspace },
    "delete_slack_app",
    "recheck_slack_app_delete",
    "recreate_slack_app",
  ),
  ...read(onRoutine, "set_routine_channels"),
  ...read(
    { ...onRoutine, person_routine: thatPerson },
    "create_routine",
    "pause_routine",
    "resume_routine",
    "save_routine_instructions",
    "edit_routine",
    "run_routine",
    "delete_routine",
  ),
  ...read({ api_key: readsApiKey }, "create_api_key", "revoke_api_key"),

  ...read(
    ofWorkspace,
    "set_slack_secret",
    "delete_slack_secret",
    "install_slack_system_app",
    "disconnect_slack_system_app",
    "set_github_app",
    "delete_github_app",
    "set_github_ceiling",
    "set_github_setup_skipped",
    "set_github_packages_token",
    "delete_github_packages_token",
    "set_github_packages_allowlist",
    "add_repository",
    "import_repository",
    "resolve_repository",
    "remove_repository",
    "set_repository_branch",
    "set_repository_github_app",
    "register_skill_repository",
    "remove_skill_repository",
    "update_skill_repository_ref",
    "update_skill_repository_access",
    "set_skill_repository_switch",
    "create_workspace_mcp_server",
    "delete_workspace_mcp_server",
    "set_workspace_mcp_default_install",
    "set_workspace_mcp_accepted_auth_kinds",
    "set_workspace_mcp_connection_layers",
    "decide_egress_request",
    "allow_package",
    "end_package_allowance",
    "resolve_package_alert",
    "set_achievement_judge",
    "set_web_fetch_preflight",
    "set_web_search",
    "set_public_web_read",
    "set_new_agent_packages",
    "set_channel_reading",
    "set_shared_channels",
  ),
  ...read(
    { skill: ofWorkspace.workspace, extension_bundle: ofWorkspace.workspace },
    "register_extension",
    "approve_extension",
    "archive_extension",
    "revert_extension",
    "set_skill_default_install",
  ),
  ...read(
    {
      ...onAgent,
      skill: ofWorkspace.workspace,
      extension_bundle: ofWorkspace.workspace,
    },
    "attach_extension",
    "detach_extension",
  ),
  ...read(
    mcpConnection("agent.settings_read"),
    "set_workspace_mcp_credential",
    "disconnect_workspace_mcp_server",
    "read_workspace_mcp_tools",
  ),
  // The account and its folder are on the screen of who manages the agent.
  ...read(
    mcpConnection("agent.manage"),
    "connect_workspace_mcp_server",
    "set_mcp_default_folder",
  ),
  ...read({ workspace: toolRulesOrOwnTools }, "set_workspace_mcp_tools"),
  ...read({ workspace: tokenEnding }, "revoke_mcp_token"),
  ...read(
    { workspace: either(personInResult, ofWorkspace.workspace) },
    "confirm_mcp_token_revoked",
  ),
  ...read(
    {
      workspace: byHolder({
        workspace: "api_connection.manage",
        agent: "agent.manage",
      }),
    },
    "create_api_connection",
    "update_api_connection",
    "set_api_connection_key",
    "delete_api_connection",
  ),
  ...read(
    {
      workspace: byHolder({
        workspace: "workspace.manage",
        agent: "egress_destination.read",
      }),
    },
    "allow_egress_destination",
    "remove_egress_destination",
  ),
  ...read(
    { workspace: either(thatPerson, ofWorkspace.workspace) },
    "request_egress_destination",
  ),
  ...read({ workspace: readsItsSetting }, "set_settings_credential"),

  ...read(
    ofInstallation,
    "create_login_provider",
    "update_login_provider",
    "refresh_login_provider_discovery",
    "set_login_provider_secret",
    "test_login_provider",
    "enable_login_provider",
    "disable_login_provider",
    "delete_login_provider",
    "connect_login_directory",
    "confirm_login_directory",
    "disconnect_login_directory",
    "set_password_login",
    "set_credential_lifetimes",
    "apply_credential_lifetimes",
    "revoke_conversation_runtime_token",
    "delete_conversation_runtime_token",
    "enroll_conversation_runtime_token",
    "expire_conversation_runtime_token",
    "create_egress_ca",
    "rotate_egress_ca",
    "import_connection",
    "create_connection",
    "set_connection_models",
    "set_connection_model_billing",
    "disable_connection",
    "enable_connection",
    "retry_connection",
    "update_installation_config",
    "connect_monitoring",
    "disconnect_monitoring",
    "update_slack_settings",
    "update_github_webhook_settings",
  ),

  ...read(
    { workspace: may("workspace.read") },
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
    "rename_workspace",
    "set_memory_ceiling",
  ),
  ...read(
    { team: may("workspace.read") },
    "create_team",
    "rename_team",
    "delete_team",
  ),
  ...read(
    { user: may("workspace.read") },
    "add_team_member",
    "remove_team_member",
    "set_team_member_role",
  ),
  ...read({ team: may("team.channel.manage") }, "set_team_managing_channel"),

  ...read(
    { workspace: may("member.manage") },
    "bootstrap_owner",
    "recover_owner",
    "set_primary_owner",
    "transfer_primary_owner",
    "set_workspace_permissions",
  ),
  ...read(
    { user: may("member.manage") },
    "disable_member",
    "enable_member",
    "disable_user",
    "enable_user",
    "block_member",
    "unblock_member",
    "finish_disable_member",
    "note_slack_deactivation",
  ),
  ...read(
    { user: either(personItIsOn, may("member.manage")) },
    "unlink_company_account",
    "change_member_role",
    "issue_password_reset",
    "reset_password",
    "lock_login",
  ),
  // By whose account it is, whoever linked it.
  ...read({ user: personItIsOn }, "link_account", "unlink_account"),
  ...read(
    { workspace: either(thatPerson, may("member.manage")) },
    "link_login_method",
    "unlink_login_method",
    "rename_self",
  ),
  ...read({ invite: may("member.manage") }, "invite_member", "revoke_invite"),
  ...read(
    { invite: either(thatPerson, may("member.manage")) },
    "accept_invite",
  ),

  ...read(
    {
      agent: may("agent.budget_read"),
      user: either(personItIsOn, may("usage.people_read")),
      workspace: may("usage.installation_read"),
    },
    "resolve_unknown_budget",
    "adjust_unknown_budget",
  ),
  ...read(
    { workspace: may("workspace.emergency_stop") },
    "emergency_stop_workspace",
    "reenable_workspace",
  ),
  ...read(
    { workspace: may("conversation.delete") },
    "release_conversation_deletions",
  ),
  ...read({ workspace: may("audit_retention.manage") }, "set_audit_retention"),
  ...read(
    { workspace: may("audit_slack_text.manage") },
    "set_audit_slack_text",
  ),
  ...read({ workspace: may("session_cleanup.manage") }, "set_output_retention"),
  // The primary owner's alone, as what is of a person who left.
  ...read({ user: may("audit_retention.manage") }, "delete_departed_memory"),

  // No longer written: an earlier release's row is read by nobody.
  ...read(
    {},
    "bootstrap_admin",
    "recover_admin",
    "set_emergency_admin",
    "takeover",
    "request_push",
    "resolve_push",
    "decide_push",
    "reopen_pull_request",
    "revoke_egress_token",
    "resolve_session_env",
    "reject_session_env",
    "resolve_session_engine_settings",
    "refuse_hide_request",
    "delete_conversation_records",
    "set_agent_access_settings",
    "set_agent_engine_settings",
    "set_agent_pull_request_settings",
    "add_agent_admin",
    "remove_agent_admin",
    "assign_ownerless_agent_admin",
    "bind_credential",
    "unbind_credential",
    "approve_slack_notice",
    "revoke_slack_notice",
    "set_team_budget_limit",
    "set_github_pull_request_settings",
    "set_connection_auto_mode",
    "import_mcp_server",
    "create_mcp_server",
    "disable_mcp_server",
    "set_mcp_server_workspaces",
    "set_personal_mcp_review_all",
    "set_agent_api_connection",
    "acknowledge_skill_repository_notice",
    "update_extension_sync",
    "set_workspace_engine_settings",
    "set_env_variable",
    "delete_env_variable",
    "set_env_variable_grants",
  ),
};

const targetOf = ({ target_ref: target }: ReceiptRead): Target =>
  "session_id" in target
    ? { kind: "session", id: target.session_id }
    : "user_id" in target
      ? { kind: "user", id: target.user_id }
      : target.resource;

/** Whether `caller` did what the receipt records: a key by itself, a person by whatever they came. */
export function didReceipt(receipt: ReceiptRead, caller: Caller): boolean {
  const { principal } = caller.subject;
  const { actor } = receipt;
  if (principal === null || actor === undefined) return false;
  return principal.kind === "user"
    ? same(actor.actor_user_id, principal.id)
    : actor.principal.kind === principal.kind &&
        same(actor.principal.id, principal.id);
}

/** Whether `caller` reads what the receipt holds, not only how it ended. */
export async function readsReceipt(
  receipt: ReceiptRead,
  caller: Caller,
  ask: Pick<Reading, "allows" | "did" | "routineAgent">,
): Promise<boolean> {
  const target = targetOf(receipt);
  // A newer server's operation, or a target a row does not name, has no judge.
  const readers: Readers = Object.hasOwn(RECEIPT_READERS, receipt.operation)
    ? RECEIPT_READERS[receipt.operation as ReceiptOperation]
    : {};
  const judge = Object.hasOwn(readers, target.kind)
    ? readers[target.kind as TargetKind]
    : undefined;
  if (judge === undefined) return false;
  const { principal } = caller.subject;
  return judge({
    ...ask,
    receipt,
    target,
    person: principal?.kind === "user" ? principal.id : null,
    workspaceId: caller.ownerId,
  });
}

const WITHHELD_ERROR =
  "It failed; what it was about is shown to those who may see it now";

/** The receipt as who did it is told it after losing sight of what it is on. */
export const outcomeOf = (receipt: ReceiptRead): ReceiptRead => ({
  ...receipt,
  result: null,
  error: receipt.error && { ...receipt.error, message: WITHHELD_ERROR },
});
