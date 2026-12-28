import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    config: "runtime_config",
    why: "said only to a worker that announces classifier_blocked",
  },
  {
    config: "restore_runtime_configs[]",
    why: "the server says it in the claim's own runtime_config alone",
  },
].map(({ config, why }) => ({
  problem: `/bootstrap-claim response $.${config}.classifier_blocked: the receiver refuses this key (additionalProperties: false)`,
  why,
  proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
})) satisfies Accepted[];
