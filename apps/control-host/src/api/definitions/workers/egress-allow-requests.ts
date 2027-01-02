import {
  agentIdParamsSchema,
  createEgressAllowRequestResponseSchema,
  createEgressAllowRequestSchema,
  decideEgressAllowRequestSchema,
  egressAllowRequestParamsSchema,
  egressAllowRequestSchema,
  listAgentEgressAllowRequestsQuerySchema,
  listAgentEgressAllowRequestsResponseSchema,
  listEgressAllowRequestsQuerySchema,
  listEgressAllowRequestsResponseSchema,
  returnOpenEgressAllowRequestsResponseSchema,
  returnOpenEgressAllowRequestsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  ADDRESSES_TO_MEMBERS,
  EGRESS_DESTINATION_MANAGERS,
  EXAMPLE_AGENT_ID,
  EXAMPLE_USER_ID,
  SINCE_PRESENT_TEAM,
} from "../shared.ts";

const EXAMPLE_EGRESS_ALLOW_REQUEST_ID = "8c2f4a1e-6b3d-4e9f-a017-2d5c7e9b1f30";

const EXAMPLE_EGRESS_ALLOW_REQUEST = {
  id: EXAMPLE_EGRESS_ALLOW_REQUEST_ID,
  host: "api.example.com",
  port: 443,
  state: "open",
  agents: [
    {
      agent_id: EXAMPLE_AGENT_ID,
      requested_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
      note: "The release notes fetch needs it",
      first_denied_on: "2026-12-08",
      last_denied_on: "2026-12-11",
      recorded_denied_turns: 3,
      denied_methods: ["POST"],
      requested_at: "2026-12-11T03:00:00.000Z",
    },
  ],
  created_at: "2026-12-11T03:00:00.000Z",
  decided_by: null,
  decided_at: null,
  scope: null,
  reason: null,
  last_returned: null,
};

const EGRESS_ALLOW_REQUEST_PAGE =
  "The latest asked first (ties by id), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400.";

const EGRESS_RECORDED_DENIED_TURNS =
  "Each ask carries the agent's refusals of the address as recorded when it asked: `first_denied_on` and `last_denied_on` (UTC dates) and `recorded_denied_turns`, the recorded turns it was refused in, not connection attempts. The same attempt refused the same destination again within 5 seconds of the proxy's earlier answer is recorded once, so `recorded_denied_turns` can be below the turns that were refused. It counts only sessions the caller may view whose refusals are still kept, and is left out when there are none. `denied_methods` names the methods those refusals were refused for, where the proxy read the request; it is left out when none was read and on an ask from before it was kept. An agent's manager reads the dates, turns and methods only since the agent's present managing team came to it, each left out when none is kept.";

export const egressAllowRequestsApi = defineApi({
  createEgressAllowRequest: {
    method: "post",
    path: "/v1/agents/{id}/egress-allow-requests",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Network access: ask to allow an address the agent was refused",
    description: `Asks the workspace's owners to allow a host:port the egress proxy refused this agent's sessions. Only an address the agent has a recorded refusal of (as GET /v1/agents/{id}/egress-denials lists it) may be asked for; else 400 \`not_denied\`. An address an allowed address of the whole workspace or of this agent already covers is 409 \`already_allowed\`. One request is open per host:port in the workspace: an ask for an address another agent asked for joins it (200, \`outcome\` \`joined\`), and asking again for the same agent keeps the one ask (200, \`already_requested\`), with a second person added to those told the answer. \`note\` is one line for the owners, kept from the agent's first asker. ${EGRESS_RECORDED_DENIED_TURNS} Owners and the agent's managers (\`egress_request.create\`) signed in to the console as a person. So may a member of the workspace for an address the agent was refused in a turn they asked for themselves, while they may read that session (as GET /v1/sessions/{id}/refused-addresses lists it); they are answered with their own ask, and of an earlier one only when it was made. Anyone else, and any API key, is 403. An id that is no agent of this workspace, or a deleted one, is 404. A guest and a person from another organization is 403 too, a manager or an owner among them. Everyone who asked is told the owners' answer in a Slack direct message from the agent, while they are a member, are told of the agent, and manage it or still see a session they asked from. Writes a \`request_egress_destination\` receipt when it adds the agent's ask.`,
    auth: "session",
    body: createEgressAllowRequestSchema,
    requestExample: { host: "api.example.com", port: 443 },
    success: {
      status: 201,
      schema: createEgressAllowRequestResponseSchema,
      description:
        "201 with a new request; 200 when the ask joined the open one or was there already. The request carries only this agent's ask.",
      example: { outcome: "created", request: EXAMPLE_EGRESS_ALLOW_REQUEST },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `already_allowed`: an allowed address already covers it. `address_blocked`: a block row covers it, so no allow would open it until an owner removes the block.",
    },
    idempotent: false,
  },
  listAgentEgressAllowRequests: {
    method: "get",
    path: "/v1/agents/{id}/egress-allow-requests",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Network access: the agent's requests to allow an address",
    description: `The requests the agent asked, open, allowed, returned and cancelled (\`cancelled\`: its managing team changed while it was open), each with only this agent's ask. ${SINCE_PRESENT_TEAM} ${EGRESS_ALLOW_REQUEST_PAGE} Owners, the agent's managers and the people in its managing team and additional teams (\`egress_denial.read\` on the agent) signed in to the console as a person; anyone else, and any API key, is 403. ${ADDRESSES_TO_MEMBERS} An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: named(
      "ListAgentEgressAllowRequestsQuery",
      listAgentEgressAllowRequestsQuerySchema,
    ),
    success: {
      status: 200,
      schema: listAgentEgressAllowRequestsResponseSchema,
      description: "A page of the agent's requests.",
      example: { items: [EXAMPLE_EGRESS_ALLOW_REQUEST], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listEgressAllowRequests: {
    method: "get",
    path: "/v1/workspace/egress-allow-requests",
    tag: "Workspace settings",
    summary: "Network access: the requests to allow an address",
    description: `${EGRESS_DESTINATION_MANAGERS} The workspace's open requests (\`state\` \`open\`, the default) or its allowed, returned and cancelled ones (\`closed\`), with every agent's ask and \`last_returned\`, the latest earlier request for the same host:port that was returned. \`open_count\` is how many are open, whatever the page. ${EGRESS_RECORDED_DENIED_TURNS} ${EGRESS_ALLOW_REQUEST_PAGE} Reading changes nothing.`,
    auth: "session",
    timeZone:
      "The IANA name of the time zone the reader is in, such as `Asia/Seoul`: `first_denied_on` and `last_denied_on` are the dates there. Without it, or with a name that is not known, they are UTC dates.",
    query: listEgressAllowRequestsQuerySchema,
    success: {
      status: 200,
      schema: listEgressAllowRequestsResponseSchema,
      description: "A page of the workspace's requests.",
      example: {
        items: [EXAMPLE_EGRESS_ALLOW_REQUEST],
        next_cursor: null,
        open_count: 1,
      },
    },
    errors: [400, 401, 403, 503],
  },
  decideEgressAllowRequest: {
    method: "post",
    path: "/v1/workspace/egress-allow-requests/{id}/decision",
    params: egressAllowRequestParamsSchema,
    tag: "Workspace settings",
    summary: "Network access: allow or return a request",
    description: `${EGRESS_DESTINATION_MANAGERS} \`allow\` with \`scope\` \`workspace\` adds one allowed address for the whole workspace; \`agent\` adds one for each agent that asked and is not archived, and is 409 \`requesters_archived\` with the request left open when every one is. \`methods\` allows it for those methods only, as POST /v1/workspace/egress-destinations does (left out or null: read only, GET, HEAD and OPTIONS; all seven: every method); a path pattern is not taken here. The address is judged now exactly as POST /v1/workspace/egress-destinations judges it, with the same 400 and 503 answers (\`packages_redirect_host\`, \`trace_collector_host\`, \`resolves_to_private\`, \`address_not_allowed\`, \`private_address_unacknowledged\` without \`acknowledge_private: true\`, \`unreachable\`, …), and a refused one leaves the request open. The allowed addresses, the request's close and its receipt commit together or not at all. \`return\` closes it with \`reason\`; the agents' managers may ask again, as a new request. Another workspace's id is 404, a request already decided 409 \`request_closed\`. Writes a \`decide_egress_request\` receipt, and an \`allow_egress_destination\` one for each address added.`,
    auth: "session",
    body: decideEgressAllowRequestSchema,
    requestExample: { decision: "allow", scope: "workspace" },
    success: {
      status: 200,
      schema: egressAllowRequestSchema,
      description: "The request as decided.",
      example: {
        ...EXAMPLE_EGRESS_ALLOW_REQUEST,
        state: "allowed",
        decided_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
        decided_at: "2026-12-11T04:00:00.000Z",
        scope: "workspace",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "`reason_code` `request_closed`: it was already allowed, returned or cancelled. `requesters_archived`: `scope` `agent`, and every agent that asked is archived; allow it for the workspace or return it. `address_blocked`: a block row covers the address; remove the block first. The request stays open.",
    },
    idempotent: false,
  },
  returnOpenEgressAllowRequests: {
    method: "post",
    path: "/v1/workspace/egress-allow-requests/return-open",
    tag: "Workspace settings",
    summary: "Network access: return every open request",
    description: `${EGRESS_DESTINATION_MANAGERS} Returns every open request of the workspace with one \`reason\`, and no other workspace's. Writes a \`decide_egress_request\` receipt for each, marked \`all_open\`.`,
    auth: "session",
    body: returnOpenEgressAllowRequestsSchema,
    requestExample: { reason: "Not needed for this release" },
    success: {
      status: 200,
      schema: returnOpenEgressAllowRequestsResponseSchema,
      description: "How many requests were returned.",
      example: { returned: 2 },
    },
    errors: [400, 401, 403, 413, 503],
    idempotent: false,
  },
});
