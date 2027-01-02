import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "/bootstrap-claim response $.runtime_config.builtin_tools: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a worker that announced `builtin_tool_values`; another has the tools in `disallowed_tools`",
    proof: "packages/platform/src/workers/worker-gateway-builtin-tools.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].builtin_tools: the receiver refuses this key (additionalProperties: false)",
    why: "never written: the configs offered are kept without it",
    proof: "packages/platform/src/workers/worker-gateway-builtin-tools.test.ts",
  },
] satisfies Accepted[];
