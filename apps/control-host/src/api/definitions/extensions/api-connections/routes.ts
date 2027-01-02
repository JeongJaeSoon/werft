import {
  agentApiConnectionParamsSchema,
  agentIdParamsSchema,
  apiConnectionParamsSchema,
  createApiConnectionRequestSchema,
  createApiConnectionResponseSchema,
  deleteApiConnectionResponseSchema,
  listAgentApiConnectionsResponseSchema,
  listApiConnectionsResponseSchema,
  putApiConnectionKeyRequestSchema,
  putApiConnectionKeyResponseSchema,
  updateApiConnectionRequestSchema,
  updateApiConnectionResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../../define.ts";
import { EXAMPLE_AGENT_ID } from "../../shared.ts";

export const apiConnectionsApi = defineApi({
  createApiConnection: {
    method: "post",
    path: "/v1/workspace/api-connections",
    tag: "Workspace settings",
    summary: "Register an API connection",
    description:
      "Workspace owners can register exact HTTPS hosts and a port for each host. The port defaults to 443. Register each field as a Bearer credential or a named request header. Any specified stand-in length must leave at least 14 characters after its prefix. Every agent uses the connection once it has a key, and its hosts are open to requests that carry that key. A connection to `npm.pkg.github.com` or `rubygems.pkg.github.com` also opens the host GitHub sends the download on to, to GET and HEAD without the key, unless its `methods` leave GET out. The key goes with the `methods` and `path_patterns` named. With neither, it goes with requests that read (GET, HEAD, OPTIONS) and with whatever else an allowed address opens at the same host and port. With a `value` for every field the key is saved along with it, or nothing is. A host Werft attaches its own credentials to (a model connection not allowed apart, a repository's Git host, a GitHub Enterprise Server's API, the object store, an MCP server or a package registry) is refused with `credential_route_host`. This writes a create_api_connection receipt, and a set_api_connection_key one with a key.",
    auth: "session",
    body: createApiConnectionRequestSchema,
    requestExample: {
      name: "Metrics API",
      hosts: [{ host: "metrics.example.com" }],
      fields: [{ field_no: 1, env_name: "METRICS_TOKEN", placement: "bearer" }],
    },
    success: {
      status: 201,
      schema: createApiConnectionResponseSchema,
      description: "The ID of the registered connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [400, 401, 403, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  putApiConnectionKey: {
    method: "put",
    path: "/v1/workspace/api-connections/{id}/key",
    params: apiConnectionParamsSchema,
    tag: "Workspace settings",
    summary: "Set or replace a connection's key",
    description:
      "Workspace owners can set the workspace connection's key. Supply a printable ASCII value of at least eight bytes for every registered field. A saved value is never returned, not even in part. Each successful save creates a new version and writes a set_api_connection_key receipt.",
    auth: "session",
    body: putApiConnectionKeyRequestSchema,
    requestExample: {
      fields: [{ field_no: 1, value: "example-value-0000" }],
    },
    success: {
      status: 200,
      schema: putApiConnectionKeyResponseSchema,
      description: "The saved version.",
      example: { version: 1 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  updateApiConnection: {
    method: "patch",
    path: "/v1/workspace/api-connections/{id}",
    params: apiConnectionParamsSchema,
    tag: "Workspace settings",
    summary: "Change which requests an API connection's key goes with",
    description:
      "Workspace owners can change which requests the workspace connection's key goes with, without saving the key again. `methods` and `path_patterns` mean what they mean for a new connection; one left out stays as it is saved, and an empty `path_patterns` removes the saved ones. Send the three values the list gave as `expected_rules`: when they are not the saved ones, or a request without it would change them, the answer is 409 `settings_changed` and nothing changes. The change applies from the next request. This writes an update_api_connection receipt with the values before and after, unless nothing changes.",
    auth: "session",
    body: updateApiConnectionRequestSchema,
    requestExample: {
      methods: ["GET", "HEAD", "OPTIONS", "POST"],
      expected_rules: {
        methods: ["GET", "HEAD", "OPTIONS"],
        path_patterns: [],
        follows_allowed: true,
      },
    },
    success: {
      status: 200,
      schema: named(
        "UpdateApiConnectionResponse",
        updateApiConnectionResponseSchema,
      ),
      description: "The ID of the connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  deleteApiConnection: {
    method: "delete",
    path: "/v1/workspace/api-connections/{id}",
    params: apiConnectionParamsSchema,
    tag: "Workspace settings",
    summary: "Delete an API connection",
    description:
      "Workspace owners can delete a workspace connection with its key. No agent's session gets it from its next request, and its hosts close unless they are allowed apart. This writes a delete_api_connection receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: named(
        "DeleteApiConnectionResponse",
        deleteApiConnectionResponseSchema,
      ),
      description: "The ID of the connection that is gone.",
      example: { id: "019a0000-0000-7000-8000-0000000000c1" },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  listApiConnections: {
    method: "get",
    path: "/v1/workspace/api-connections",
    tag: "Workspace settings",
    summary: "List API connections",
    description:
      "Workspace owners can list the workspace's connections: their hosts, their fields, which requests the key goes with (`methods`, `path_patterns` and `follows_allowed`), whether a key is saved (`has_key`), who last changed them, the UTC date a key last went out, the agents it went out for in the last 7 days (`used_by`) and the agents that use their own connection in its place (`replaced_by`). `closes_on_delete` says which addresses a delete would close. On a host, it is true when the address closes for every agent there is now, or, while there is none, for agents made later. When it closes for some agents only, `stays_open_to` names those it stays open to. When it closes for none there is now but for those made later, `closes_to_new_agents` is true. Agents made later are judged by the defaults they are made with (GitHub on, public web read off). On an agent of `replaced_by`, `closes_on_delete` lists the addresses where only this connection opens some of the requests the agent's own key goes with. An address marked `unused` takes no key of a connection, since Werft attaches its own credentials there; when that holds for some agents only, `unused_for` names them. No key or part of a key is returned.",
    auth: "session",
    success: {
      status: 200,
      schema: listApiConnectionsResponseSchema,
      description: "The connections, by name.",
      example: {
        connections: [
          {
            id: "019a0000-0000-7000-8000-0000000000c1",
            name: "METRICS_TOKEN",
            hosts: [
              {
                host: "metrics.example.com",
                port: 443,
                closes_on_delete: true,
              },
            ],
            fields: [
              {
                field_no: 1,
                env_name: "METRICS_TOKEN",
                env_name_usable: true,
                placement: "bearer",
                param_name: null,
              },
            ],
            opens_hosts: true,
            methods: ["GET", "HEAD", "OPTIONS"],
            path_patterns: [],
            follows_allowed: true,
            has_key: true,
            updated_at: "2026-01-01T00:00:00.000Z",
            updated_by: "019a0000-0000-7000-8000-0000000000a1",
            updated_by_name: "Kim Minji",
            last_used_on: "2026-12-20",
            used_by: [{ agent_id: EXAMPLE_AGENT_ID, name: "Release helper" }],
            replaced_by: [],
          },
        ],
      },
    },
    errors: [401, 403, 503],
    idempotent: false,
  },
  listAgentApiConnections: {
    method: "get",
    path: "/v1/agents/{id}/api-connections",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "List an agent's API connections",
    description:
      "Agent managers can list the agent's own connections and the workspace's. A workspace connection that shares a variable name with one of the agent's is marked overridden: the agent's sessions do not use it. Each address says in `open` whether the agent's requests can carry the connection's key to it as the settings stand, never without a saved key (`has_key`), and in `closes_on_delete` whether deleting the connection would close it to the agent. `last_used_on` is the UTC date the key last went out for this agent. An address marked `unused` takes no key of a connection, since Werft attaches its own credentials there. No key or part of a key is returned.",
    auth: "session",
    success: {
      status: 200,
      schema: listAgentApiConnectionsResponseSchema,
      description: "The connections, by name.",
      example: {
        connections: [
          {
            id: "019a0000-0000-7000-8000-0000000000c2",
            name: "METRICS_TOKEN",
            hosts: [
              {
                host: "metrics.example.com",
                port: 443,
                closes_on_delete: false,
                open: false,
              },
            ],
            fields: [
              {
                field_no: 1,
                env_name: "METRICS_TOKEN",
                env_name_usable: true,
                placement: "bearer",
                param_name: null,
              },
            ],
            opens_hosts: false,
            methods: ["GET", "HEAD", "OPTIONS"],
            path_patterns: [],
            follows_allowed: true,
            has_key: true,
            updated_at: "2026-01-01T00:00:00.000Z",
            updated_by: "019a0000-0000-7000-8000-0000000000a1",
            updated_by_name: "Kim Minji",
            last_used_on: null,
            level: "agent",
            overridden: false,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  createAgentApiConnection: {
    method: "post",
    path: "/v1/agents/{id}/api-connections",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Register an API connection for an agent",
    description:
      "Agent managers can register a connection only this agent uses. It replaces a workspace connection of the same variable name, with its own key, hosts and placement. When an agent manager registers it, it opens no address: the key goes only with requests that an allowed address, or the workspace connection it replaces, opens at the same host and port. `methods` and `path_patterns` can limit it further. With a `value` for every field the key is saved along with it, or nothing is. A host Werft attaches its own credentials to (a model connection not allowed apart, a repository's Git host, a GitHub Enterprise Server's API, the object store, an MCP server or a package registry) is refused with `credential_route_host`. This writes a create_api_connection receipt, and a set_api_connection_key one with a key.",
    auth: "session",
    body: createApiConnectionRequestSchema,
    requestExample: {
      name: "METRICS_TOKEN",
      hosts: [{ host: "metrics.example.com" }],
      fields: [{ field_no: 1, env_name: "METRICS_TOKEN", placement: "bearer" }],
    },
    success: {
      status: 201,
      schema: createApiConnectionResponseSchema,
      description: "The ID of the registered connection.",
      example: { id: "019a0000-0000-7000-8000-0000000000c2" },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["ALREADY_EXISTS"] },
    idempotent: false,
  },
  putAgentApiConnectionKey: {
    method: "put",
    path: "/v1/agents/{id}/api-connections/{connection_id}/key",
    params: agentApiConnectionParamsSchema,
    tag: "Agents",
    summary: "Set or replace the key of an agent's connection",
    description:
      "Agent managers can set the key of the agent's own connection. The connection's hosts stay as they were registered. This writes a set_api_connection_key receipt.",
    auth: "session",
    body: putApiConnectionKeyRequestSchema,
    requestExample: {
      fields: [{ field_no: 1, value: "example-value-0000" }],
    },
    success: {
      status: 200,
      schema: putApiConnectionKeyResponseSchema,
      description: "The saved version.",
      example: { version: 1 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  deleteAgentApiConnection: {
    method: "delete",
    path: "/v1/agents/{id}/api-connections/{connection_id}",
    params: agentApiConnectionParamsSchema,
    tag: "Agents",
    summary: "Delete an agent's API connection",
    description:
      "Agent managers can delete the agent's own connection with its key. A workspace connection of the same variable name applies again from the next request. This writes a delete_api_connection receipt.",
    auth: "session",
    success: {
      status: 200,
      schema: named(
        "DeleteApiConnectionResponse",
        deleteApiConnectionResponseSchema,
      ),
      description: "The ID of the connection that is gone.",
      example: { id: "019a0000-0000-7000-8000-0000000000c2" },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});
