/**
 * Differences from the worker protocol baseline that do not break a worker of
 * that release, each with the test that shows why. `problem` is the
 * contract test's line, word for word; `proof` is a repository path.
 *
 * Example: a field a control-host adds to a strict response object only for
 * workers that announce a capability the baseline worker cannot send, proved
 * by the gateway test that leaves it out without that capability.
 *
 * Refreshing the baseline turns entries stale; the contract test then fails
 * until they are removed.
 */
export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem:
      "/bootstrap-claim response $.runtime_config.mcp_servers: the receiver's maxItems is 10; the sender's is 66",
    why: "A claim holds more than 10 entries only for a session with more than AGENT_WORKSPACE_MCP_SERVERS_MAX workspace servers, and such a session is claimed only by a worker that announced `workspace_mcp_wide`, which a baseline worker cannot send. A restore config's servers are the same session's.",
    proof: "packages/db/src/workspace-mcp-egress.integration.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].mcp_servers: the receiver's maxItems is 10; the sender's is 66",
    why: "A claim holds more than 10 entries only for a session with more than AGENT_WORKSPACE_MCP_SERVERS_MAX workspace servers, and such a session is claimed only by a worker that announced `workspace_mcp_wide`, which a baseline worker cannot send. A restore config's servers are the same session's.",
    proof: "packages/db/src/workspace-mcp-egress.integration.test.ts",
  },
  {
    problem: 'error $.error.code: the receiver refuses "NO_APPROVER"',
    why: "Only a registration answers NO_APPROVER, as a 409 that is not retryable. A baseline worker cannot read the code, so it takes the answer as an untyped refusal it does not retry and closes the request as refused: the engine denies the call at once, as a worker that reads the code does.",
    proof: "apps/worker/src/gateway-client.test.ts",
  },
  {
    problem: 'error $.error.code: the receiver refuses "LAST_AGENT_ADMIN"',
    why: "Only DELETE /v1/agents/{id}/admins/{kind}/{subject_id} answers it (409), a public /v1 route for a signed-in person; no worker route answers it and a worker never calls that one.",
    proof: "apps/control-host/src/api/routes/access-control/teams.test.ts",
  },
  {
    problem:
      'error $.error.code: the receiver refuses "ADMIN_SUBJECT_INACTIVE"',
    why: "Only POST /v1/ownerless-agents/{id}/admins answers it (409), a public /v1 route for a signed-in owner or admin; no worker route answers it and a worker never calls that one.",
    proof: "apps/control-host/src/api/routes/access-control/teams.test.ts",
  },
  {
    problem: 'error $.error.code: the receiver refuses "AGENT_NOT_OWNERLESS"',
    why: "Only POST /v1/ownerless-agents/{id}/admins answers it (409), a public /v1 route for a signed-in owner or admin; no worker route answers it and a worker never calls that one.",
    proof: "apps/control-host/src/api/routes/access-control/teams.test.ts",
  },
];
