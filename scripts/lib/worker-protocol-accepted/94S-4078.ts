import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "/bootstrap-claim response $.runtime_config.mcp_servers[].asks: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a worker that announced `workspace_mcp_asks`",
    proof:
      "packages/platform/src/workers/mcp-egress/builtin-mcp-servers.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].mcp_servers[].asks: the receiver refuses this key (additionalProperties: false)",
    why: "never written: the configs offered are made as for a worker that did not announce it",
    proof:
      "packages/platform/src/workers/mcp-egress/builtin-mcp-servers.test.ts",
  },
] satisfies Accepted[];
