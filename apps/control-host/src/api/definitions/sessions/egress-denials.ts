import {
  agentIdParamsSchema,
  listEgressDenialSummariesQuerySchema,
  listEgressDenialSummariesResponseSchema,
  listSessionEgressDenialsQuerySchema,
  listSessionEgressDenialsResponseSchema,
  sessionIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  ADDRESSES_TO_MEMBERS,
  EXAMPLE_AGENT_ID,
  SINCE_PRESENT_TEAM,
} from "../shared.ts";

const EGRESS_DENIAL_LINES =
  "The latest refused first (ties by agent, host and port, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. The host and port are kept, never a path, with why: `reasons`, `methods` and `hints` each say once what is among the line's refusals, and `last_reason` is why the latest was refused. `not_listed` is an address no allowed address covers; the other reasons are of an allowed address the proxy read a request to and refused (`method`, `path`, `blocked`, `traversal`, `rule_error`, `websocket`), or whose certificate the tool did not finish TLS with (`tls_handshake_failed`), or a model call that carried the web search tool while web search is off for the agent (`web_search_off`, on the model connection's host). Of a request to an API connection's address: `not_connected` (no connection is on for it), `foreign_key` (a key slot held another value), `keyless` (it opens only to the given key), `key_rules` (the key is not set to go with this method or path, so allowing the address changes nothing), `look_around`, `two_connections`, `place` (guests or other organizations may take part), `no_key` and `key_unusable`; `method`, `path`, `traversal` and `blocked` are used there too. Of a session's own request to GitHub's API: `github_read_only` (a request that writes: its token only reads, and without the token a write needs an allowed address), `github_api_only` (a GitHub Enterprise Server takes only API requests with that token), `github_unavailable` (no GitHub App token could be issued), `access_lost` (whoever asked can no longer use the session) and `budget_spent` (the agent's monthly budget is 0 or spent). A host longer than a DNS name may be is refused before any connection and kept cut to its first 253 characters. The hint `git_fetch` says a git clone or fetch was among them. A line stays after the workspace's audit retention (`audit_retention_days`) passes its last refusal.";

const EXAMPLE_EGRESS_DENIAL_SUMMARY = {
  agent_id: EXAMPLE_AGENT_ID,
  host: "api.example.com",
  port: 443,
  first_denied_on: "2026-12-08",
  last_denied_on: "2026-12-11",
  denied_turns: 3,
  reasons: ["method"],
  last_reason: "method",
  methods: ["POST"],
  hints: ["git_fetch"],
};

export const egressDenialsApi = defineApi({
  listSessionEgressDenials: {
    method: "get",
    path: "/v1/sessions/{id}/egress-denials",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Read the destinations the egress proxy refused the session",
    description:
      "Each host and port the egress proxy refused the session's engine, oldest first (ties by id), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. One item per turn and destination however often it was refused, with the first refusal's `reason`: `not_listed` for an address no allowed address covers, else why a request to an allowed address was refused, with its `method` and, for a git clone or fetch, the `hint` `git_fetch`. `turn_id` is null for a refusal outside a turn. The host and port are kept, never a path. The items stay after the attempt ends, and after the workspace's audit retention (`audit_retention_days`) passes. A session the caller may not read is 404; one they may read is 403 unless they are an owner, a manager of the session's agent or among the people in its managing team and additional teams (`egress_denial.read`). " +
      `${ADDRESSES_TO_MEMBERS} API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: named(
      "ListSessionEgressDenialsQuery",
      listSessionEgressDenialsQuerySchema,
    ),
    success: {
      status: 200,
      schema: listSessionEgressDenialsResponseSchema,
      description: "A page of the session's refused destinations.",
      example: {
        items: [
          {
            turn_id: "2",
            host: "api.example.com",
            port: 443,
            created_at: "2026-12-08T09:12:44.000Z",
            reason: "method",
            method: "POST",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listWorkspaceEgressDenials: {
    method: "get",
    path: "/v1/workspace/egress-denials",
    tag: "Workspace settings",
    summary: "Network access: the destinations the egress proxy refused",
    description: `The host and port the egress proxy refused the workspace's sessions because they are not allowed, one line per agent, host and port: \`agent_id\` (null for sessions without an agent), \`first_denied_on\` and \`last_denied_on\` (the UTC dates it was first and last refused) and \`denied_turns\`, the recorded turns it was refused in (each turn and destination counts once, however often within it; the same attempt refused the same destination again within 5 seconds of the proxy's earlier answer is recorded once, so \`denied_turns\` and \`last_denied_on\` go by what was recorded). \`denied_turns\` counts only sessions the caller may view, and is left out when they may view none. ${EGRESS_DENIAL_LINES} Owners (\`egress_denial.read\` on the workspace); anyone else is 403. API keys are refused. Reading changes nothing.`,
    auth: "session",
    query: named(
      "ListEgressDenialSummariesQuery",
      listEgressDenialSummariesQuerySchema,
    ),
    success: {
      status: 200,
      schema: listEgressDenialSummariesResponseSchema,
      description: "A page of the workspace's refused destinations.",
      example: { items: [EXAMPLE_EGRESS_DENIAL_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 503],
  },
  listAgentEgressDenials: {
    method: "get",
    path: "/v1/agents/{id}/egress-denials",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "Network access: the destinations the egress proxy refused the agent",
    description: `The host and port the egress proxy refused the agent's sessions because they are not allowed, one line per host and port, as GET /v1/workspace/egress-denials lists them for this agent. ${SINCE_PRESENT_TEAM} ${EGRESS_DENIAL_LINES} Owners, the agent's managers and the people in its managing team and additional teams (\`egress_denial.read\` on the agent); anyone else is 403. ${ADDRESSES_TO_MEMBERS} API keys are refused. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.`,
    auth: "session",
    query: named(
      "ListEgressDenialSummariesQuery",
      listEgressDenialSummariesQuerySchema,
    ),
    success: {
      status: 200,
      schema: listEgressDenialSummariesResponseSchema,
      description: "A page of the agent's refused destinations.",
      example: { items: [EXAMPLE_EGRESS_DENIAL_SUMMARY], next_cursor: null },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
