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
      "/bootstrap-claim response $.runtime_config.mcp_servers: the receiver's maxItems is 66; the sender's is unbounded",
    why: "A session with more than 64 workspace servers is claimed only by a worker that announced workspace_mcp_ordered; any other is told to wait (503, retryable) before a claim is built.",
    proof: "packages/db/src/sessions/workspace-mcp-egress.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.runtime_config.workspace_mcp_left_out: the receiver refuses this key (additionalProperties: false)",
    why: "Set only when the session's snapshot left a server out, and such a session is claimed only by a worker that announced workspace_mcp_ordered.",
    proof: "packages/platform/src/workers/worker-gateway-workspace-mcp.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].mcp_servers: the receiver's maxItems is 66; the sender's is unbounded",
    why: "Restore configs go out in the same claim, behind the same workspace_mcp_ordered wait as runtime_config.",
    proof: "packages/db/src/sessions/workspace-mcp-egress.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].workspace_mcp_left_out: the receiver refuses this key (additionalProperties: false)",
    why: "The gateway never writes it into a restore config, only into runtime_config.",
    proof: "packages/platform/src/workers/worker-gateway-workspace-mcp.test.ts",
  },
  // User variables are retired: `env` left the response, with its three
  // code-only checks, in runtime_config and in each restore config. The
  // baseline worker does not require the field and runs without it.
  ...[
    "$.runtime_config.env refine abfc3760714f77c6",
    "$.runtime_config.env{key} refine a471a339ea65b8f2",
    "$.runtime_config.env.* refine",
    "$.restore_runtime_configs[].env refine abfc3760714f77c6",
    "$.restore_runtime_configs[].env{key} refine a471a339ea65b8f2",
    "$.restore_runtime_configs[].env.* refine",
  ].map((check) => ({
    problem: `/bootstrap-claim response: code-only check ${check} changed or went away; JSON Schema cannot show what it accepted`,
    why: "No claim carries env any more, whatever the worker announced, so the checks on its names and values have nothing to check.",
    proof: "packages/platform/src/workers/worker-gateway-user-env.test.ts",
  })),
];
