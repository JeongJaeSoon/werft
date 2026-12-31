import {
  type AgentWorkspaceMcpServerList,
  GOOGLE_DRIVE_MCP,
  type ListLinkedAccountsResponse,
  type McpFolder,
  type PersonalMcpConnectionList,
  type WorkspaceMcpServerList,
} from "@werft-ai/contracts";

/** Every list of connected services with a row of each kind. */

const AT = "2026-12-01T01:00:00.000Z";
const id = (last: number) =>
  `00000000-0000-4000-8000-0012${String(last).padStart(8, "0")}`;
export const DRIVE = id(2);
const BRAND = { kind: "brand", brand: "google_drive" } as const;
const PERSON = { user_id: id(90), display_name: "정서윤" };
/** The one whose account stopped working. */
export const STOPPED = "sentry";
const KEY_ACCOUNT = {
  email: "werft-drive-shared-folders@hanbit-internal-tools.example.com",
  service_account: true,
};
const SERVERS = "/v1/workspace/mcp-servers";

const agents = (...names: string[]) =>
  names.map((name, at) => ({ id: id(50 + at), name }));

type Server = WorkspaceMcpServerList["items"][number];

const server = (over: Partial<Server>): Server => ({
  id: id(1),
  name: "helpdesk",
  url: "https://helpdesk.example.com/mcp",
  auth_kind: "oauth",
  accepted_auth_kinds: ["oauth"],
  connection_layers: ["workspace", "agent", "user"],
  redirect_uri: "https://console.example.com/callback",
  oauth: {
    issuer: "https://helpdesk.example.com",
    scope: null,
    client_registration: "manual",
    client_id: "client-1",
    has_client_secret: true,
    dcr_supported: false,
  },
  bearer: null,
  connection: {
    state: "active",
    reauth_reason: null,
    connected_by: PERSON,
    connected_at: AT,
    granted_scope: null,
    access_expires_at: null,
  },
  tool_default: "allow_all",
  tools: [],
  tools_skipped: 0,
  tools_read_at: AT,
  default_install: true,
  agents: [],
  created_by: PERSON,
  created_at: AT,
  ...over,
});

const personal = (
  at: number,
  name: string,
  over: Partial<PersonalMcpConnectionList["items"][number]> = {},
  connection: Partial<
    PersonalMcpConnectionList["items"][number]["connection"]
  > = {},
): PersonalMcpConnectionList["items"][number] => ({
  server_id: id(at),
  name,
  accepted_auth_kinds: ["oauth", "bearer"],
  connection: {
    state: "none",
    auth_kind: null,
    reauth_reason: null,
    connected_at: null,
    granted_scope: null,
    access_expires_at: null,
    ...connection,
  },
  bearer_last4: null,
  tool_count: null,
  ...over,
});
const SIGNED_IN = {
  state: "active",
  auth_kind: "oauth",
  connected_at: AT,
} as const;

const workspace: WorkspaceMcpServerList = {
  items: [
    server({ agents: agents("문서 지기", "배포", "리뷰 도우미", "문의") }),
    server({
      id: DRIVE,
      name: GOOGLE_DRIVE_MCP.name,
      url: GOOGLE_DRIVE_MCP.url,
      icon: BRAND,
      agents: agents("문서 지기"),
      connection: { ...server({}).connection, account: KEY_ACCOUNT },
    }),
    server({
      id: id(3),
      name: STOPPED,
      connection: { ...server({}).connection, state: "needs_reauth" },
    }),
    // The most a row says: every fact it can have, and the longest state.
    server({
      id: id(4),
      name: "crm",
      agents: agents("고객 문의 도우미", "배포", "리뷰 도우미", "문의"),
      connection: { ...server({}).connection, state: "needs_reauth" },
      session_left_out: "server_too_large",
    }),
    server({
      id: id(5),
      name: "imported",
      agents: agents("고객 문의 도우미"),
      connection: { ...server({}).connection, state: "none" },
      unchecked: true,
    }),
  ],
};

const linked: ListLinkedAccountsResponse = {
  items: [
    {
      id: id(20),
      user_id: PERSON.user_id,
      provider: "slack",
      external_tenant: "T0EXAMPLE",
      external_user_id: "U0EXAMPLE",
      external_tenant_name: "한빛",
      external_user_name: "정서윤",
      status: "active",
      verified_at: AT,
      revision: 1,
      expires_at: null,
    },
  ],
  linkable_providers: ["slack", "github"],
};

const mine: PersonalMcpConnectionList = {
  items: [
    personal(
      2,
      GOOGLE_DRIVE_MCP.name,
      {
        icon: BRAND,
        accepted_auth_kinds: ["oauth"],
        tool_count: 24,
      },
      {
        ...SIGNED_IN,
        account: {
          email: "seoyun.jeong.long-address@hanbit-internal.example.com",
          service_account: false,
        },
      },
    ),
    personal(
      3,
      STOPPED,
      {},
      {
        ...SIGNED_IN,
        state: "needs_reauth",
        reauth_reason: "invalid_grant",
      },
    ),
    personal(4, "wiki", { tool_count: 7 }, SIGNED_IN),
    personal(5, "calendar", {
      accepted_auth_kinds: ["oauth"],
      sign_in_ready: false,
    }),
    personal(6, "notes"),
  ],
};

const forAgent: AgentWorkspaceMcpServerList = {
  items: [
    {
      server_id: DRIVE,
      name: GOOGLE_DRIVE_MCP.name,
      icon: BRAND,
      on: true,
      state: "active",
      connected_by: PERSON,
      tool_count: 0,
      tool_default: "allow_all",
      tools: [],
      agent_connection: {
        allowed: true,
        accepted_auth_kinds: ["oauth"],
        // Its row comes open, with every button an account has.
        state: "needs_reauth",
        auth_kind: "oauth",
        reauth_reason: "invalid_grant",
        bearer_last4: null,
        connected_by: PERSON,
        connected_at: AT,
        tool_count: null,
        account: KEY_ACCOUNT,
      },
    },
  ],
};

const impact = { agents: 12, channels: 34, routines: 5 };

const folder: McpFolder = {
  id: "folder-sales",
  name: "영업",
  shared_drive: true,
  writable: true,
  readers: { anyone: false, domains: [], groups: [], people: 24 },
};
const folders: McpFolder[] = [
  folder,
  {
    ...folder,
    id: "folder-everyone",
    name: "전사 공유 자료와 분기 보고를 모아 두는 폴더",
    readers: {
      anyone: false,
      domains: ["hanbit-internal-tools.example.com"],
      groups: ["기획팀"],
      people: 3,
    },
  },
  {
    ...folder,
    id: "folder-unread",
    name: "인사",
    shared_drive: false,
    readers: null,
  },
];

export const connections = (agentId: string): Record<string, unknown> => {
  const own = `/v1/agents/${agentId}/mcp/workspace-servers`;
  return {
    [SERVERS]: workspace,
    [`${SERVERS}/${DRIVE}/folders`]: {
      folders: ["회의록", "분기 보고"],
      more: true,
    },
    [`${SERVERS}/${DRIVE}/default-folder`]: { folder },
    [`${SERVERS}/${DRIVE}/folder-choices`]: { folders, more: true },
    [`${SERVERS}/${DRIVE}/impact`]: impact,
    "/v1/linked-accounts": linked,
    "/v1/linked-accounts/mcp-servers": mine,
    [own]: forAgent,
    [`${own}/${DRIVE}/impact`]: impact,
  };
};
