import { BOT_SCOPES } from "@werft-ai/contracts";

export const OPENAPI_VERSION = "0.1.0-alpha";

export const CONFLICTS = [400, 401, 404, 409];

export const STOPPED_WRITES_NOTE =
  "Here: an emergency stop of the agent, its channel or the workspace holds, the session's execution is revoked, or an owner stopped the session, so nothing is written to GitHub from it (`reason_code: session_stopped`), whoever asks. Asked again right before the call is sent. Ask again once the session can be used again.";

// Every sign-in route that takes a token (setup, invite, reset, provider).
export const TOKEN_REQUESTS_LIMITED =
  "More than 30 of these requests from one client network (an IPv4 address or an IPv6 /64) within a minute, whatever they answered (`Retry-After` is the time left).";

// Example values shared across declarations, so the examples read as one
// session's story.
export const EXAMPLE_SESSION_ID = "0f8b6a52-3d1e-4c7a-9b2f-5e6d7c8a9b01";

export const EXAMPLE_RECEIPT_ID = "c4a1e9d2-7b3f-4e8a-a6c5-1d2e3f4a5b6c";

export const EXAMPLE_USER_ID = "3e7f1a90-5c2d-4b8e-8f61-2a9d0c4b7e35";

export const EXAMPLE_AGENT_ID = "8d2c4f1a-6b3e-4a9d-b7c5-2e1f0a9b8c7d";

export const EXAMPLE_ROUTINE = {
  id: "2f6c8e1a-4b7d-4c9e-a1f3-6d8b0c2e4a57",
  agent_id: EXAMPLE_AGENT_ID,
  name: "Yesterday's failed deploys",
  instructions: "Sum up yesterday's failed deploys and who is looking at each.",
  schedule: { kind: "weekdays", time: "09:00" },
  time_zone: "Asia/Seoul",
  channel_id: "C0123456789",
  thread_ts: null,
  run_token_max: 200000,
  kind: "task",
  sources: null,
  updates_repository_id: null,
  state: "on",
  paused_reason: null,
  next_run_at: "2026-12-15T00:00:00.000Z",
  consecutive_misses: 0,
  created_by_user_id: EXAMPLE_USER_ID,
  created_at: "2026-12-14T02:10:00.000Z",
  revision: 0,
};

export const EXAMPLE_WORKSPACE_MCP_SERVER_ID =
  "6a1f0c2e-9b4d-4e7a-8c3f-1d5e7b9a2c40";

export const MCP_SERVICE_ACCOUNT =
  "For Google Drive's MCP server only (another answers 400 `service_account_unsupported`). Send the text of a Google service account's JSON key file (400 `service_account_key_invalid` when it is none). Werft signs its own token requests with the key, as the account itself and never as a person of the domain, and connects only after a search with it was carried out (400 `tool_refused` when it was not). The key is kept as a secret until the connection is removed or replaced, and is never sent back.";

export const MCP_FOLDERS =
  "Asks Google Drive now, with the connected account, for the names of up to 20 folders it sees. None is no failure: a folder shared a moment ago can take a while to appear. Another server answers 400 `folders_unsupported`, one that is not connected 400 `not_connected`.";

export const EXAMPLE_MCP_FOLDERS = { folders: ["Team documents"], more: false };

export const EXAMPLE_MCP_FOLDER = {
  id: "example-folder",
  name: "Team documents",
  shared_drive: true,
  writable: true,
  readers: {
    anyone: false,
    domains: ["example.com"],
    groups: [],
    people: 3,
  },
};

export const MCP_FOLDER_CHOICES =
  "Asks Google Drive now, with the connected account, for up to 20 folders it can make a new file in, with who can open what is in each. `name` keeps those with it in their name. `readers` is null for a folder Google did not say that of. Another server answers 400 `folders_unsupported`, one that is not connected 400 `not_connected`.";

export const MCP_DEFAULT_FOLDER =
  "The folder new spreadsheets, documents and presentations asked for in a public channel go to, null when none is set, when the server is not connected, and for a server other than Google Drive. Its name and who can open what is in it are read from Google with the connected account at this moment; what Google does not say is null, and the folder keeps the name it was picked by.";

export const PUT_MCP_DEFAULT_FOLDER =
  "Sets the folder new files of the connected account go to, or none with `folder_id: null`. The folder is read with the account first: one it cannot make a file in answers 400 `folder_unusable`, and one Google says nothing of 400 `folder_unread`. Disconnecting the account clears the folder, and so does connecting again unless it is known to be the same account. Another server answers 400 `folders_unsupported`, one that is not connected 400 `not_connected`. Writes a `set_mcp_default_folder` receipt with the folder before and after; `receipt_id` is null when nothing changed.";

export const EXAMPLE_MCP_IMPACT = { agents: 2, channels: 5, routines: 3 };

/** What a save that names the values it began from answers, over newer ones. */
export const savedSince = (...fields: string[]) =>
  `Send what you last read as ${fields.map((field) => `\`${field}\``).join(" and ")}: if someone else saved since, the call answers 412 \`VERSION_MISMATCH\` and changes nothing.`;

export const MCP_TOOL_CHANGES =
  "The answer's `tool_changes` names the tools added, removed, or now marked as writing or as reading since the list before; it is absent on a connection's first reading, and all four lists are empty when nothing changed. A tool added is off until a person turns it on, whatever the server's default. So is one that now writes on a server that lets only reading tools through, and one that now reads stays off there. A list that could not be read to its end turns nothing off: the one before it stays, and `tool_changes` has `unfinished: true`. Changes are written to a `read_workspace_mcp_tools` receipt.";

export const EGRESS_DESTINATION_MANAGERS =
  "Workspace owners signed in to the console as a person; anyone else, and any API key, is 403.";

export const SINCE_PRESENT_TEAM =
  "Of an agent that changed its managing team, anyone but the workspace's owners reads only what came since the present team has it.";

export const ADDRESSES_TO_MEMBERS =
  "A guest and a person from another organization is 403 too, a manager of the agent among them, unless they own the workspace.";

export const SKILL_MANAGERS = "Owners signed in to the console as a person.";

export const EXAMPLE_SKILL_VERSION_ID = "7c3e9a1f-2d4b-4e6a-8f0c-5b1d3e7a9c20";

export const EXAMPLE_SLACK_APP_REDIRECT = `https://console.example.ts.net/agents/${EXAMPLE_AGENT_ID}/slack/callback`;

export const EXAMPLE_SLACK_APP = {
  id: "6a1d3e5f-2b4c-4d8e-9f0a-1b2c3d4e5f60",
  kind: "agent",
  agent_id: EXAMPLE_AGENT_ID,
  state: "created",
  app_id: "A0B1C2D3E4F",
  client_id: "1234567890.9876543210",
  redirect_url: EXAMPLE_SLACK_APP_REDIRECT,
  created_by_token_user: "U0ISSUER",
  created_at: "2026-10-23T09:00:00Z",
  updated_at: "2026-10-23T09:00:00Z",
  secrets: {
    slack_signing_secret: {
      configured: true,
      last4: "c3d4",
      updated_at: "2026-10-23T09:00:00Z",
      updated_by: null,
    },
    slack_client_secret: {
      configured: true,
      last4: "e5f6",
      updated_at: "2026-10-23T09:00:00Z",
      updated_by: null,
    },
    slack_bot_token: {
      configured: false,
      last4: null,
      updated_at: null,
      updated_by: null,
    },
  },
};

export const EXAMPLE_SLACK_AUTHORIZE_URL = `https://slack.com/oauth/v2/authorize?${new URLSearchParams(
  {
    client_id: EXAMPLE_SLACK_APP.client_id,
    scope: BOT_SCOPES.join(","),
    redirect_uri: EXAMPLE_SLACK_APP_REDIRECT,
  },
)}`;

export const EXAMPLE_WORKSPACE = {
  id: "9d2c4e61-8a3b-4f70-b1e5-6c0a7d3f2b98",
  slug: "acme",
  name: "Acme",
  settings: {
    dispatch_model: null,
    kill_switch: false,
    daily_cost_limit_usd: null,
    idle_pause_minutes: 30,
    audit_retention_days: 90,
    output_retention_days: null,
    slack_guest_enabled: false,
    web_fetch_preflight: false,
    audit_slack_text_hidden: false,
    channel_history_days: 7,
    channel_history_posts: 50,
    channel_search: true,
    shared_channel_calls: true,
    shared_channel_tools: false,
    shared_channel_files: false,
    achievement_judge: {
      connection_id: null,
      threshold: 0.9,
      on_evidence: true,
      every_n_turns: null,
      on_idle: false,
      transcript: "recent",
      daily_budget_usd: 1,
      max_per_session: 20,
    },
  },
  created_at: "2026-10-01T09:00:00Z",
};

export const EXAMPLE_TEAM_ID = "019a0000-0000-7000-8000-00000000b0a1";

export const EXAMPLE_TEAM = {
  id: EXAMPLE_TEAM_ID,
  workspace_id: EXAMPLE_WORKSPACE.id,
  name: "research owners",
  member_count: 2,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-10-23T09:00:00Z",
  revision: 3,
  managing_slack_channel_id: null,
  managing_slack_channel: null,
};

export const NOTICE_MANAGER =
  "Owners (`workspace.manage`), signed in; an API key is 403 whatever its scopes.";

export const SETTINGS_MANAGERS =
  "A workspace owner (`installation.settings.manage`), signed in; an API key is 403 whatever its scopes.";

export const LOGIN_PROVIDER_MANAGERS = `${SETTINGS_MANAGERS} Changing sign-in methods takes the workspace's primary owner (\`login_method.manage\`).`;

export const LOGIN_PROVIDER_EXAMPLE = {
  id: "5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
  display_name: "Keycloak",
  issuer: "https://idp.example.com/realms/acme",
  redirect_uri:
    "https://console.example.com/auth/callback/5b0c7e2a-9d41-4f6b-8a3e-7c1d2e3f4a5b",
  authorization_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/auth",
  token_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/token",
  jwks_uri: "https://idp.example.com/realms/acme/protocol/openid-connect/certs",
  userinfo_endpoint:
    "https://idp.example.com/realms/acme/protocol/openid-connect/userinfo",
  endpoint_hosts: ["idp.example.com"],
  signing_algs: ["RS256"],
  pkce_advertised: true,
  discovery_checked_at: "2026-10-18T09:00:00Z",
  client_id: "werft-console",
  token_auth_method: "client_secret_basic",
  client_secret: { last4: "9f3a", updated_at: "2026-10-18T09:05:00Z" },
  pending_client_secret: null,
  allowed_domains: ["example.com"],
  jit_role: null,
  require_verified_email: true,
  state: "enabled",
  tested_at: "2026-10-18T09:10:00Z",
  revision: 4,
  created_at: "2026-10-18T09:00:00Z",
  updated_at: "2026-10-18T09:12:00Z",
} as const;

export const EXAMPLE_AGENT = {
  id: EXAMPLE_AGENT_ID,
  workspace_id: EXAMPLE_WORKSPACE.id,
  slug: "finance",
  name: "Finance analyst",
  description: "Reads the quarterly reports and flags outliers.",
  character: { kind: "whale", color: "blue" },
  managing_team_id: EXAMPLE_TEAM_ID,
  managing_team_name: "Finance",
  status: "active",
  active_settings_id: null,
  activation_revision: -1,
  packages_enabled: false,
  security_level: "standard",
  docker_policy: "repository",
  agent_account_public_channels: false,
  dm_enabled: true,
  without_manager: false,
  without_manager_since: null,
  created_by: EXAMPLE_USER_ID,
  created_at: "2026-10-11T08:00:00Z",
  updated_at: "2026-10-11T08:00:00Z",
};

export const EXAMPLE_GIT_COMMIT = "4f2a9c1e7b3d5a8f0c6e2b9d1a4f7c3e5b8d0a2c";

export const ACCEPTED_RECEIPT = {
  receipt_id: EXAMPLE_RECEIPT_ID,
  receipt_status: "accepted",
};

export const RESERVED_HERE =
  "Reserved: this operation does not currently return it, because it accepts a session in that state.";
