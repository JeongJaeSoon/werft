import {
  agentIdParamsSchema,
  listAgentEgressLogQuerySchema,
  listEgressLogResponseSchema,
  listSessionRefusedAddressesResponseSchema,
  listWorkspaceEgressLogQuerySchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  ADDRESSES_TO_MEMBERS,
  EXAMPLE_AGENT_ID,
  EXAMPLE_SESSION_ID,
  SINCE_PRESENT_TEAM,
} from "../shared.ts";

const EXAMPLE_EGRESS_LOG = [
  {
    result: "reached",
    agent_id: EXAMPLE_AGENT_ID,
    agent_name: "Release helper",
    host: "github.com",
    port: 443,
    first_on: "2026-12-08",
    last_on: "2026-12-11",
    turns: 12,
    sessions: [
      {
        id: EXAMPLE_SESSION_ID,
        title: "Draft the release notes",
        last_at: "2026-12-11T02:40:05.000Z",
      },
    ],
    route: "repository",
    route_ref: "sample-app",
    network: "public",
    allowed_by: [],
    requests: 48,
    bytes_sent: 61_440,
    bytes_received: 5_242_880,
  },
  {
    result: "denied",
    agent_id: EXAMPLE_AGENT_ID,
    agent_name: "Release helper",
    host: "api.example.com",
    port: 443,
    first_on: "2026-12-08",
    last_on: "2026-12-10",
    reasons: ["method"],
    last_reason: "method",
    methods: ["POST"],
    hints: [],
    blocked: false,
    allowed: false,
    secret_levels: [],
    request: null,
    notice: null,
    action: "allow",
  },
];

const EGRESS_LOG_LINES =
  "The latest UTC date first, then by host and port; `limit` lines a page (default 50, at most 100), and `next_cursor` back as `cursor` for the next. `first_on` and `last_on` are UTC dates; they, the lines and the counts cover every session. `turns` counts, and `sessions` names, only sessions the caller may view, `sessions` at most the latest three, each with the time; both are left out when they may view none. `result` keeps one kind of line, `from` what was reached or refused on that UTC date or later (a turn that went on past midnight counts whole, so its line can begin on the day before), `q` the addresses that contain it. A `reached` line is one way out (`route`): `forward` for an allowed address, `public_web_read` for one public web read opened, `repository` for a git clone or fetch and `packages` for a public package registry, with `route_ref` the repository's catalog id or the registry's name. `allowed_by` names the wildcards that opened it. `requests`, `bytes_sent` and `bytes_received` are null together when none or not all of it was counted, as for git and package requests of before the egress proxy counted them; `at_least` then has the same three of what was counted, and is left out when none was; a TLS tunnel the proxy does not read into counts as one request. A `denied` line tells the reasons and methods as `GET /v1/workspace/egress-denials` does, and how the address stands now: `blocked`, `allowed` (since it was last refused), `request` (the agent's latest request to allow it: `open`, `allowed`, `returned` with its `reason`, or `cancelled`; null for none, and once an allowed address was refused again) and, for `key_rules`, `secret_levels`, where the secrets are kept whose own limits hold it off. `notice` says why allowing the address opens nothing: `packages_route` for a public package registry's, which only the agent's `packages_enabled` opens, `credential_route` for one Werft calls with a key of its own, or null. `action` is what the caller may do that would open it: `allow` (answer `request` when it is open, else add the address), `request`, or null, as it always is with a `notice` and for an agent that is archived or deleted.";

export const egressLogApi = defineApi({
  listSessionRefusedAddresses: {
    method: "get",
    path: "/v1/sessions/{id}/refused-addresses",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Read what each ended turn was refused, as it stands now",
    description:
      "The addresses the egress proxy refused the session, one item per ended turn, host and port, by turn and then address, with everything the session has in one answer. A turn that still runs and a refusal outside a turn are left out, and a path is never kept. `blocked`, `allowed`, `request`, `notice` and `action` say how the address stands now, as in a refused line of GET /v1/agents/{id}/egress-log: `action` is `allow` for a workspace owner, `request` for anyone else the item is shown to who has not asked yet, and null when neither would open the address. Workspace owners and the agent's managers read every turn, a manager only from when its managing team became responsible. Anyone else who may read the session reads only the turns they asked for themselves, and `request.reason` only on a request they made; `agent_id` is null, and so is `action`, for someone who is not told of the agent. The list is empty for a guest or a person from another organization, a manager or an owner among them. `may_request_any` is true for those who may ask for any address the agent was refused: the owners and the managers. A session the caller may not read is 404. API keys are refused. Reading changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: listSessionRefusedAddressesResponseSchema,
      description: "The session's refused addresses.",
      example: {
        items: [
          {
            turn_id: "2",
            agent_id: "3f1c9a52-7d44-4b8e-9c61-52a1e0b7d938",
            host: "docs.example.com",
            port: 443,
            reasons: ["not_listed"],
            last_reason: "not_listed",
            methods: [],
            hints: [],
            blocked: false,
            allowed: false,
            secret_levels: [],
            request: null,
            notice: null,
            action: "request",
          },
        ],
        may_request_any: false,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listWorkspaceEgressLog: {
    method: "get",
    path: "/v1/workspace/egress-log",
    tag: "Workspace settings",
    summary:
      "Network access: the addresses the workspace's sessions reached and were refused",
    description: `What the workspace's sessions reached outside and were refused, in one list, a line per agent, address and way out. ${EGRESS_LOG_LINES} \`agent_id\` keeps one agent's lines; an id that is no agent of this workspace, or a deleted one, is 404. Owners (\`egress_access.read\` and \`egress_denial.read\` on the workspace; with \`result\`, the one it asks for); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: listWorkspaceEgressLogQuerySchema,
    success: {
      status: 200,
      schema: listEgressLogResponseSchema,
      description: "A page of the workspace's access log.",
      example: { items: EXAMPLE_EGRESS_LOG, next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listAgentEgressLog: {
    method: "get",
    path: "/v1/agents/{id}/egress-log",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Network access: the addresses the agent's sessions reached and were refused",
    description: `The agent's lines, as GET /v1/workspace/egress-log lists them. ${EGRESS_LOG_LINES} ${SINCE_PRESENT_TEAM} Owners, the agent's managers and its teams' members (\`egress_access.read\` and \`egress_denial.read\` on the agent; with \`result\`, the one it asks for); anyone else is 403. ${ADDRESSES_TO_MEMBERS} API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: listAgentEgressLogQuerySchema,
    success: {
      status: 200,
      schema: listEgressLogResponseSchema,
      description: "A page of the agent's access log.",
      example: { items: EXAMPLE_EGRESS_LOG, next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
