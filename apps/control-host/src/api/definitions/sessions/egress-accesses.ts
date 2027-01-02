import {
  agentIdParamsSchema,
  egressRequestFileQuerySchema,
  listEgressAccessesQuerySchema,
  listEgressAccessSummariesResponseSchema,
  listEgressRequestsQuerySchema,
  listEgressRequestsResponseSchema,
  listSessionEgressAccessesResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  ADDRESSES_TO_MEMBERS,
  EXAMPLE_AGENT_ID,
  SINCE_PRESENT_TEAM,
} from "../shared.ts";

const EGRESS_ACCESS_ROUTES_NOTE =
  "`route` is how it went out: `forward` for an address an owner allowed, `repository` for a git clone or fetch (`route_ref` is the repository's catalog id), `packages` for a public package registry (`route_ref` is the registry's name). Pass `route` to read one route alone. `connections` counts the tunnels that stood, or the requests for plain HTTP, git and packages; it and the byte totals are added a few seconds after the access, so a line the proxy has not reported yet reads 0. The host and port are kept, never a path, a query, a header or a body. A host longer than a DNS name may be is kept cut to its first 253 characters. `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400.";

const EXAMPLE_EGRESS_ACCESS_LINE = {
  route: "packages",
  route_ref: "npm",
  host: "registry.npmjs.org",
  port: 443,
  network: "public",
  connections: 412,
  bytes_sent: 183_204,
  bytes_received: 25_839_117,
};

const EXAMPLE_EGRESS_ACCESS_SUMMARY = {
  ...EXAMPLE_EGRESS_ACCESS_LINE,
  agent_id: EXAMPLE_AGENT_ID,
  first_on: "2026-12-08",
  last_on: "2026-12-11",
  turns: 3,
};

const EGRESS_REQUEST_FILE =
  "It is UTF-8 CSV with a byte order mark and its headings in `language`. Times are UTC. A path is cut at its `?`. The requests of sessions the caller may not view are not in it, not even as a total. A text that begins as a spreadsheet's formula does (`=`, `+`, `-` or `@`, wide ones too and after any spaces, a tab or a line break) has `'` put before it. It is written as it is read, and what the caller may see is asked again all along: a file that breaks off, the caller having signed out or a read having failed, ends in an error and not as a whole one.";

const EXAMPLE_EGRESS_REQUEST = {
  id: "0b8a2f4e-6c1d-4f9a-9d3b-5e7a1c2b4d6f",
  agent_id: EXAMPLE_AGENT_ID,
  agent_name: "Release helper",
  session_id: "6f1d9c3a-2b7e-4a85-8c40-1e9d5f7a3b21",
  turn_id: "3",
  requester_kind: "user",
  requester_id: "9a4c7e21-5b3d-4f68-a1c9-2d8e6f0b7a53",
  requester_name: "Kim Minji",
  connection_id: "c2e5a8b1-7d4f-4c36-9a20-8f1b3d6e9c47",
  connection_name: "Metrics",
  identity: null,
  key_level: "workspace",
  key_version: 1,
  method: "GET",
  host: "metrics.example.com",
  port: 443,
  path: "/v1/query?range=***",
  path_truncated: false,
  allowed_at: "2026-12-11T02:40:05.000Z",
  ended_at: "2026-12-11T02:40:05.400Z",
  status: 200,
  bytes_sent: 420,
  bytes_received: 1830,
  end_reason: "done",
};

export const egressAccessesApi = defineApi({
  listSessionEgressAccesses: {
    method: "get",
    path: "/v1/sessions/{id}/egress-accesses",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Read the addresses the session's engine reached outside",
    description: `Each address the session's engine was allowed to reach, one line per turn, route and address, oldest first (ties by id). \`turn_id\` is null for a way out outside a turn, such as the clone a session starts with. ${EGRESS_ACCESS_ROUTES_NOTE} The lines stay after the attempt ends. A session the caller may not read is 404; one they may read is 403 unless they are an owner, a manager of the session's agent or among the people in its managing team and additional teams (\`egress_access.read\`). ${ADDRESSES_TO_MEMBERS} API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: listEgressAccessesQuerySchema,
    success: {
      status: 200,
      schema: listSessionEgressAccessesResponseSchema,
      description: "A page of the addresses the session reached.",
      example: {
        items: [
          {
            ...EXAMPLE_EGRESS_ACCESS_LINE,
            first_allowed_at: "2026-12-08T09:12:44.000Z",
            turn_id: "2",
            last_at: "2026-12-11T02:40:05.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listWorkspaceEgressAccesses: {
    method: "get",
    path: "/v1/workspace/egress-accesses",
    tag: "Workspace settings",
    summary: "Network access: the addresses the workspace's sessions reached",
    description: `The addresses the workspace's sessions' engines were allowed to reach, one line per agent, route, route reference, host, port and network: \`agent_id\` (null for sessions without an agent), \`first_on\` and \`last_on\` (the UTC dates it was first and last reached), \`turns\` (the turns that reached it, of the sessions the caller may view; a way out outside a turn counts none, and it is left out when they may view no session) and the \`connections\` and byte totals. The latest date first, then by host and port. ${EGRESS_ACCESS_ROUTES_NOTE} Owners (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: listEgressAccessesQuerySchema,
    success: {
      status: 200,
      schema: listEgressAccessSummariesResponseSchema,
      description: "A page of the addresses the workspace's sessions reached.",
      example: { items: [EXAMPLE_EGRESS_ACCESS_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  listAgentEgressAccesses: {
    method: "get",
    path: "/v1/agents/{id}/egress-accesses",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Network access: the addresses the agent's sessions reached",
    description: `The addresses the agent's sessions' engines were allowed to reach, as GET /v1/workspace/egress-accesses lists them for this agent. ${SINCE_PRESENT_TEAM} ${EGRESS_ACCESS_ROUTES_NOTE} Owners, the agent's managers and the people in its managing team and additional teams (\`egress_access.read\` on the agent); anyone else is 403. ${ADDRESSES_TO_MEMBERS} API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: listEgressAccessesQuerySchema,
    success: {
      status: 200,
      schema: listEgressAccessSummariesResponseSchema,
      description: "A page of the addresses the agent's sessions reached.",
      example: { items: [EXAMPLE_EGRESS_ACCESS_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listWorkspaceEgressRequests: {
    method: "get",
    path: "/v1/workspace/egress-requests",
    tag: "Workspace settings",
    summary: "Network access: the requests sent to API connections' addresses",
    description: `One line per request the egress proxy sent to an API connection's address, the latest first: who asked for the turn, whose key went out (\`key_level\`), the method, host and path (every query value masked), and, once the proxy tells it, the status, byte counts and \`end_reason\`. A session's own requests to GitHub's API are listed too, with no connection and, where the GitHub App's token went out, \`identity\` \`github_app\`. No line holds a key, a header or a body. A line is listed only to someone who may view its session; the requests of the other sessions are told on the first page as \`unseen\`, one total per connection and address (\`requests\`, \`failed\`, and \`last_used_on\`, a UTC date). Filter by \`connection_id\`, \`key_level\` or \`requester_id\`; with \`requester_id\` there is no \`unseen\`. The first page also names in \`requesters\` the people behind the lines the caller may view. Owners (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: listEgressRequestsQuerySchema,
    success: {
      status: 200,
      schema: listEgressRequestsResponseSchema,
      description: "A page of the workspace's requests.",
      example: { items: [EXAMPLE_EGRESS_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  listAgentEgressRequests: {
    method: "get",
    path: "/v1/agents/{id}/egress-requests",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Network access: the agent's requests to API connections' addresses",
    description: `The agent's requests, as GET /v1/workspace/egress-requests lists them. ${SINCE_PRESENT_TEAM} Owners, the agent's managers and the people in its managing team and additional teams (\`egress_access.read\` on the agent); anyone else is 403. ${ADDRESSES_TO_MEMBERS} API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: listEgressRequestsQuerySchema,
    success: {
      status: 200,
      schema: listEgressRequestsResponseSchema,
      description: "A page of the agent's requests.",
      example: { items: [EXAMPLE_EGRESS_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  downloadWorkspaceEgressRequests: {
    method: "get",
    path: "/v1/workspace/egress-requests/file",
    tag: "Workspace settings",
    summary: "Network access: download the requests to API connections as CSV",
    description: `Every line \`GET /v1/workspace/egress-requests\` lists for the same filters, the latest first. ${EGRESS_REQUEST_FILE} Owners (\`egress_access.read\` on the workspace); anyone else is 403. API keys are refused. It changes nothing.`,
    auth: "session",
    query: egressRequestFileQuerySchema,
    success: { status: 200, download: "text/csv", description: "The file." },
    errors: [400, 401, 403, 503],
  },
  downloadAgentEgressRequests: {
    method: "get",
    path: "/v1/agents/{id}/egress-requests/file",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Network access: download the agent's requests to API connections as CSV",
    description: `Every line \`GET /v1/agents/{id}/egress-requests\` lists for the same filters, the latest first. ${EGRESS_REQUEST_FILE} Owners, the agent's managers and the people in its managing team and additional teams (\`egress_access.read\` on the agent); anyone else is 403. ${ADDRESSES_TO_MEMBERS} API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. It changes nothing.`,
    auth: "session",
    query: egressRequestFileQuerySchema,
    success: { status: 200, download: "text/csv", description: "The file." },
    errors: [400, 401, 403, 404, 503],
  },
});
