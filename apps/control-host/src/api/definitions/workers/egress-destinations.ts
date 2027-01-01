import {
  agentIdParamsSchema,
  createEgressDestinationRequestSchema,
  deleteEgressDestinationResponseSchema,
  egressDestinationListSchema,
  egressDestinationParamsSchema,
  egressDestinationSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EGRESS_DESTINATION_MANAGERS, EXAMPLE_USER_ID } from "../shared.ts";

const EXAMPLE_EGRESS_DESTINATION_ID = "3e7b1c90-4d2a-4f6e-9a58-c0d1e2f3a4b5";

const EXAMPLE_EGRESS_DESTINATION = {
  id: EXAMPLE_EGRESS_DESTINATION_ID,
  agent_id: null,
  host: "api.example.com",
  port: 443,
  network: "public",
  source: "console",
  methods: null,
  path_patterns: [],
  created_by: { user_id: EXAMPLE_USER_ID, display_name: "Mina Park" },
  created_at: "2026-12-08T01:00:00.000Z",
};

export const egressDestinationsApi = defineApi({
  listEgressDestinations: {
    method: "get",
    path: "/v1/workspace/egress-destinations",
    tag: "Workspace settings",
    summary: "Network access: the workspace's allowed addresses",
    description: `${EGRESS_DESTINATION_MANAGERS} The host:port addresses the workspace's agents may reach without a credential, for the whole workspace (\`agent_id\` null) or one agent. \`source\` \`env_import\` marks one an earlier release carried once from the installation's old forward allow lists, which nothing reads now: removing it here closes it. A row allowed for some requests only names them in \`methods\` (null: every method) and \`path_patterns\` (none: every path); a host:port may have several rows, and a request passes when one of them allows it.`,
    auth: "session",
    success: {
      status: 200,
      schema: egressDestinationListSchema,
      description:
        "The allowed addresses: the whole workspace's first, then by agent, host and port, the rows of one host:port in the order they were added.",
      example: { items: [EXAMPLE_EGRESS_DESTINATION] },
    },
    errors: [401, 403, 503],
  },
  listAgentEgressDestinations: {
    method: "get",
    path: "/v1/agents/{id}/egress-destinations",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Network access: the allowed addresses that apply to the agent",
    description:
      "The allowed addresses the agent may reach without a credential: the whole workspace's (`agent_id` null) and the agent's own, in the order the workspace's list uses. `last_used_on` is the UTC date the agent last reached the row's address (for a wildcard, any name under it), null when no use is recorded and absent on a block. It is the address's date, not the row's: a use counts for every allow row the name and port fall under, exact or wildcard, the workspace's or the agent's, and which of them let a request through is not recorded, so it does not show that a row's methods or paths were used; for an agent's manager it leaves out uses from before the managing team came to the agent. Read only; owners change them on the workspace's list. Owners, the agent's managers and the people in its managing team and additional teams (`egress_destination.read`) signed in to the console as a person; anyone else, and any API key, is 403. An id that is no agent of this workspace, or a deleted one, is 404. Reading changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: egressDestinationListSchema,
      description: "The addresses that apply to the agent.",
      example: {
        items: [{ ...EXAMPLE_EGRESS_DESTINATION, last_used_on: "2026-12-01" }],
      },
    },
    errors: [401, 403, 404, 503],
  },
  createEgressDestination: {
    method: "post",
    path: "/v1/workspace/egress-destinations",
    tag: "Workspace settings",
    summary: "Network access: add an allowed address",
    description: `${EGRESS_DESTINATION_MANAGERS} \`host\` is one exact name or IP address, or \`*.\` and a name of two labels or more (\`*.example.com\`): every name under that name at any depth, not the name itself. \`*\` alone, a name of one label after \`*.\` (\`*.com\`), a \`*\` anywhere else (\`docs.*.com\`, \`cdn*.example.com\`, \`*.*.example.com\`), a scheme, path, port or zone id is 400 \`host_invalid\`. A wildcard is saved as \`public\` without a lookup: the egress proxy resolves each name it opens and refuses a non-public answer, and a credential route or package download host under it keeps taking its own requests first. A request is allowed when a row for its exact host or a wildcard above it allows it, and the access record names the wildcard in \`allowed_by\`. \`port\` defaults to 443. \`agent_id\` left out or null allows the address for the whole workspace, otherwise for that agent only; an id that is no agent of this workspace is 404 \`agent_not_found\`. An address a credential is carried to for the workspace (a model connection's endpoint, a repository's Git host, a workspace MCP server, GitHub Packages, the object store) is saved with \`notice\` \`credential_route\`: the credential route keeps serving it, with its checks. A public package registry's address is saved with \`notice\` \`packages_route\`, and neither an allow nor a block of it changes anything: an agent fetches packages from the public registries while its own setting for them is on. Only a model connection's endpoint that no other route holds also opens directly for the session's own calls with its own key, and is listed with \`direct_calls\`; those calls are not counted in the session's usage or cost. A row for that exact host opens it beside a wildcard above it, only as far as the exact host's rows allow. One of the installation's package download hosts (\`packages_redirect_hosts\`; the same host at the same port, case, a trailing dot and IPv6 brackets aside) is 400 \`packages_redirect_host\`: only the packages route follows a redirect there. An address allowed before it became one stays. The trace collector's host, on any port, is 400 \`trace_collector_host\`: workers send spans through the installation. The name is resolved and every address judged as a model connection's endpoint is: metadata, loopback, link-local, multicast, reserved and unspecified addresses, the installation's own hosts, and public and private answers mixed are 400 \`address_not_allowed\`, whatever is acknowledged. An IP address on the internal network is added as \`private\` only with \`acknowledge_private: true\`, else 400 \`private_address_unacknowledged\`; \`acknowledge_private\` applies to IP addresses alone. A name that resolves to a private address is 400 \`resolves_to_private\`, acknowledged or not: write a private destination as its IP address. A name that does not resolve is 503 \`unreachable\`; 503 \`installation_hosts_unavailable\` or \`installation_hosts_pending\` when the installation's own addresses cannot be told just then. \`methods\` (one or more of GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS; left out or null: read only, GET, HEAD and OPTIONS; all seven: every method, stored as null) and \`path_patterns\` (regular expressions matched anywhere in the path, so anchor with \`^\`; none: every path) allow the address for those requests only, as its own row beside any other row of the same host:port: a request passes when one row allows it, and a method override header counts as a method of its own. The egress proxy reads the HTTPS of such an address request by request, under a certificate of the workspace's certificate authority for inspected HTTPS, and refuses a websocket or any other connection upgrade there; an address written as an IP address cannot be read that way, so its HTTPS is refused. A pattern is of the kind the proxy runs in one pass: no lookaround, backreference, lazy quantifier or named group, at most 512 characters, a repeat count of 100 and 1,000 compiled states, else 400 \`path_pattern_invalid\` with \`index\`, \`problem\` (\`syntax\`, \`too_long\`, \`repeat_too_large\`, \`too_complex\`) and \`at\` in \`details\`. One row's patterns take 2,000 bytes together at most, each counted as its UTF-8 bytes and 4 more, else 400 \`path_patterns_too_long\`; split them over more rows. On an address with a pattern, a path holding a dot segment, an empty segment, a backslash or an encoded dot or separator is refused. A workspace may allow any number of addresses. A plain-text port such as 80 is not encrypted: what agents send there crosses the network as written. \`kind\` \`block\` shuts host:port instead, over every allow for it, for the workspace or for the agent named; the host is checked for spelling only and nothing is resolved, and \`methods\`, \`path_patterns\` or \`preset\` with it is 400 \`block_narrowed\`. A block is listed with \`kind\` \`block\` and a null \`network\`. It does not apply to requests a credential route carries (model, Git, MCP): remove that connection to stop them. An added address opens from the next new connection, at most 5 s later; connections already open are asked about again every 30 s, and one whose address's rows name other methods or paths than when it opened is closed then. Writes an \`allow_egress_destination\` receipt with the host:port, scope, network, \`private_acknowledged\`, \`methods\` and \`path_patterns\`, and \`preset\` when the body names one: the address set (\`npm\`, \`pypi\`, \`go\`, \`crates\`, \`maven\`, \`github_content\`) the console brought the row in from. It is written on the receipt only; the row is saved as any other console row, and a later release's change to the set never reaches it.`,
    auth: "session",
    body: createEgressDestinationRequestSchema,
    requestExample: { host: "api.example.com" },
    success: {
      status: 201,
      schema: egressDestinationSchema,
      description:
        "The allowed address: 201 when this call added it, 200 with the row as it is when the workspace already allowed that host:port for that scope with the same methods and path patterns (no receipt).",
      example: EXAMPLE_EGRESS_DESTINATION,
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  deleteEgressDestination: {
    method: "delete",
    path: "/v1/workspace/egress-destinations/{id}",
    params: egressDestinationParamsSchema,
    tag: "Workspace settings",
    summary: "Network access: remove an allowed address",
    description: `${EGRESS_DESTINATION_MANAGERS} Deletes the row; another workspace's id is 404. It applies from the next new connection, at most 5 s later; connections already open are asked about again every 30 s. Writes a \`remove_egress_destination\` receipt with what the row was.`,
    auth: "session",
    success: {
      status: 200,
      schema: deleteEgressDestinationResponseSchema,
      description: "The id of the allowed address that is gone.",
      example: { id: EXAMPLE_EGRESS_DESTINATION_ID, deleted: true },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
