import type {
  EgressRequestLine,
  ListAgentApiConnectionsResponse,
  ListApiConnectionsResponse,
} from "@werft-ai/contracts";
import { AGENT_ID } from "./fake-agents.ts";
import { USER_ID } from "./fake-api.ts";

type Shared = ListApiConnectionsResponse["connections"][number];
type Mine = ListAgentApiConnectionsResponse["connections"][number];

export const WORKSPACE_LIST = "/v1/workspace/api-connections";
export const AGENT_LIST = `/v1/agents/${AGENT_ID}/api-connections`;
export const WORKSPACE_LOG = "/v1/workspace/egress-requests";
export const AGENT_LOG = `/v1/agents/${AGENT_ID}/egress-requests`;

const summary = (name: string, host: string) => ({
  id: crypto.randomUUID(),
  name,
  fields: [
    {
      field_no: 1,
      env_name: name,
      env_name_usable: true,
      placement: "bearer" as const,
      param_name: null,
    },
  ],
  hosts: [{ host, port: 443, closes_on_delete: true }],
  opens_hosts: true,
  methods: ["GET" as const, "HEAD" as const, "OPTIONS" as const],
  path_patterns: [],
  follows_allowed: true,
  has_key: true,
  updated_at: "2026-12-02T03:00:00.000Z",
  updated_by: USER_ID,
  updated_by_name: "정서윤",
  last_used_on: null,
});

/** One the workspace's list holds. */
export const shared = (
  name: string,
  host: string,
  over: Partial<Shared> = {},
): Shared => ({
  ...summary(name, host),
  used_by: [],
  replaced_by: [],
  ...over,
});

/** One an agent's list holds, open unless told otherwise, and then by itself. */
export const listed = (
  name: string,
  host: string,
  over: Partial<Mine> & {
    readonly open?: boolean;
    readonly closes?: boolean;
    readonly unused?: boolean;
  } = {},
): Mine => {
  const { unused, open = !unused, closes = open, ...rest } = over;
  return {
    ...summary(name, host),
    hosts: [
      {
        host,
        port: 443,
        open,
        closes_on_delete: closes,
        ...(unused ? { unused } : {}),
      },
    ],
    level: "agent",
    overridden: false,
    ...rest,
  };
};

/** One as v0.6.20 tells of it. */
export const older = (secret: Shared | Mine) => {
  const { id, name, hosts, fields, opens_hosts, updated_at, updated_by } =
    secret;
  return {
    id,
    name,
    hosts: hosts.map(({ host, port }) => ({ host, port })),
    fields,
    opens_hosts,
    updated_at,
    updated_by,
    ...("level" in secret
      ? { level: secret.level, overridden: secret.overridden }
      : { last_used_at: null }),
  };
};

export const requestLine = (
  over: Partial<EgressRequestLine> = {},
): EgressRequestLine => ({
  id: crypto.randomUUID(),
  agent_id: AGENT_ID,
  agent_name: "결제 담당",
  session_id: crypto.randomUUID(),
  turn_id: null,
  requester_kind: "user",
  requester_id: USER_ID,
  requester_name: "정서윤",
  connection_id: crypto.randomUUID(),
  connection_name: "SENTRY_TOKEN",
  identity: null,
  key_level: "workspace",
  key_version: 1,
  method: "GET",
  host: "sentry.example.com",
  port: 443,
  path: "/api/0/issues/?query=%2A&limit=%2A",
  path_truncated: false,
  allowed_at: "2026-12-10T02:00:00.000Z",
  ended_at: "2026-12-10T02:00:01.000Z",
  status: 200,
  bytes_sent: 10,
  bytes_received: 20,
  end_reason: "done",
  ...over,
});
