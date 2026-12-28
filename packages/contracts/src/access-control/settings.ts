import { userIdSchema } from "../shared/index.ts";
import {
  defineSettingLists,
  defineSettings,
} from "../shared/setting-definition.ts";
import {
  CREDENTIAL_LIFETIME_DEFAULT_DAYS,
  credentialLifetimesSchema,
} from "./credential-lifetimes.ts";
import { passwordLoginSchema } from "./login-providers.ts";
import { permissionPolicySchema } from "./permission-policy.ts";
import { workspaceNameSchema, workspaceSettingsSchema } from "./workspaces.ts";

const fields = workspaceSettingsSchema.shape;

/** The field itself says the shape and the default; neither is said twice. */
const kept = <K extends keyof typeof fields>(key: K) =>
  ({
    schema: fields[key],
    default: fields[key].parse(undefined),
    scope: "workspace",
    store: "workspace_settings",
  }) as const;

/** What `workspaces.settings` holds, every key of it. */
export const WORKSPACE_SETTINGS = defineSettings({
  web_search: {
    ...kept("web_search"),
    change: "workspace.manage",
    applies: "next_session",
    receipt: "set_web_search",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  web_search_domains: {
    ...kept("web_search_domains"),
    change: "workspace.manage",
    applies: "next_session",
    receipt: "set_web_search",
    move: { file: true },
  },
  public_web_read: {
    ...kept("public_web_read"),
    change: "workspace.manage",
    applies: "now",
    receipt: "set_public_web_read",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  new_agent_packages: {
    ...kept("new_agent_packages"),
    change: "workspace.manage",
    applies: "now",
    receipt: "set_new_agent_packages",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  web_fetch_preflight: {
    ...kept("web_fetch_preflight"),
    change: "workspace.manage",
    applies: "next_session",
    receipt: "set_web_fetch_preflight",
    move: { file: true },
  },
  personal_mcp_review_all: {
    ...kept("personal_mcp_review_all"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_personal_mcp_review_all",
    move: { file: true },
  },
  channel_history_days: {
    ...kept("channel_history_days"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_channel_reading",
    move: { file: true },
  },
  channel_history_posts: {
    ...kept("channel_history_posts"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_channel_reading",
    move: { file: true },
  },
  channel_search: {
    ...kept("channel_search"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_channel_reading",
    move: { file: true },
  },
  shared_channel_calls: {
    ...kept("shared_channel_calls"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_shared_channels",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  shared_channel_tools: {
    ...kept("shared_channel_tools"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_shared_channels",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  shared_channel_files: {
    ...kept("shared_channel_files"),
    change: "workspace.manage",
    applies: "next_call",
    receipt: "set_shared_channels",
    move: { file: true },
    widens: (on: boolean) => on,
  },
  github_setup_skipped: {
    ...kept("github_setup_skipped"),
    change: "workspace.manage",
    applies: "now",
    receipt: "set_github_setup_skipped",
    move: { file: false, why: "state" },
  },
  audit_retention_days: {
    ...kept("audit_retention_days"),
    change: "audit_retention.manage",
    read: "workspace.manage",
    applies: "now",
    receipt: "set_audit_retention",
    move: { file: true },
  },
  audit_slack_text_hidden: {
    ...kept("audit_slack_text_hidden"),
    change: "audit_slack_text.manage",
    read: "workspace.manage",
    applies: "now",
    receipt: "set_audit_slack_text",
    move: { file: true },
  },
  achievement_judge: {
    ...kept("achievement_judge"),
    change: "achievement_rule.manage",
    applies: "next_run",
    receipt: "set_achievement_judge",
    refs: {
      list: "connections",
      of: ({ connection_id }: { connection_id: string | null }) =>
        connection_id === null ? [] : [connection_id],
    },
    move: { file: true },
  },
  kill_switch: {
    ...kept("kill_switch"),
    change: "workspace.emergency_stop",
    applies: "now",
    receipt: "emergency_stop_workspace",
    move: { file: false, why: "state" },
  },
  slack_guest_enabled: {
    ...kept("slack_guest_enabled"),
    change: "workspace.manage",
    applies: "now",
    receipt: null,
    move: { file: false, why: "retired", ticket: "94S-3764" },
  },
  dispatch_model: {
    ...kept("dispatch_model"),
    change: "workspace.manage",
    applies: "now",
    receipt: null,
    move: { file: false, why: "retired", ticket: "94S-3817" },
  },
  daily_cost_limit_usd: {
    ...kept("daily_cost_limit_usd"),
    change: "workspace.manage",
    applies: "now",
    receipt: null,
    move: { file: false, why: "retired", ticket: "94S-3817" },
  },
  idle_pause_minutes: {
    ...kept("idle_pause_minutes"),
    change: "workspace.manage",
    applies: "now",
    receipt: null,
    move: { file: false, why: "retired", ticket: "94S-3817" },
  },
});

const lifetime = <K extends keyof typeof CREDENTIAL_LIFETIME_DEFAULT_DAYS>(
  key: K,
) =>
  ({
    schema: credentialLifetimesSchema.shape[key],
    default: CREDENTIAL_LIFETIME_DEFAULT_DAYS[key],
    scope: "installation",
    change: "installation.settings.manage",
    // A sign-in or a key made before keeps the end it has.
    applies: "next_call",
    receipt: "set_credential_lifetimes",
    store: { table: "login_settings", columns: [key] },
    move: { file: true },
  }) as const;

export const SIGN_IN_SETTINGS = defineSettings({
  web_session_max_days: lifetime("web_session_max_days"),
  personal_key_max_days: lifetime("personal_key_max_days"),
  agent_key_max_days: lifetime("agent_key_max_days"),
  operator_key_max_days: lifetime("operator_key_max_days"),
  org_admin_key_max_days: lifetime("org_admin_key_max_days"),
  password_login: {
    schema: passwordLoginSchema,
    default: "on",
    scope: "installation",
    change: "login_method.manage",
    applies: "now",
    receipt: "set_password_login",
    store: { table: "login_settings", columns: ["password_login"] },
    // Moved, it could leave nobody able to sign in there.
    move: { file: false, why: "this_installation" },
  },
  emergency_admin: {
    schema: userIdSchema.nullable(),
    default: null,
    scope: "installation",
    change: "login_method.manage",
    applies: "now",
    receipt: "set_emergency_admin",
    store: { table: "login_settings", columns: ["emergency_admin_user_id"] },
    move: { file: false, why: "people_agents" },
  },
});

export const WORKSPACE_VALUES = defineSettings({
  workspace_name: {
    schema: workspaceNameSchema,
    default: null,
    scope: "workspace",
    change: "workspace.manage",
    applies: "now",
    receipt: "rename_workspace",
    store: { table: "workspaces", columns: ["name"] },
    move: { file: false, why: "this_installation" },
  },
  permission_policy: {
    schema: permissionPolicySchema,
    default: null,
    scope: "workspace",
    change: "member.manage",
    applies: "now",
    receipt: "set_workspace_permissions",
    store: { table: "workspace_permission_policies", columns: ["policy"] },
    move: { file: false, why: "people_agents" },
  },
});

export const ACCESS_CONTROL_SETTING_LISTS = defineSettingLists({
  login_providers: {
    table: "login_providers",
    identity: "issuer",
    scope: "installation",
    change: "login_method.manage",
    applies: "now",
    receipt: "create_login_provider",
    // One is on only after its sign-in test passed at this address.
    move: { file: false, why: "this_installation" },
  },
});
