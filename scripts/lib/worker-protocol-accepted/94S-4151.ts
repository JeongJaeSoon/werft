import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  "$.runtime_config.workspace_mcp_agent_account_off",
  "$.restore_runtime_configs[].workspace_mcp_agent_account_off",
].map((key) => ({
  problem: `/bootstrap-claim response ${key}: the receiver refuses this key (additionalProperties: false)`,
  why: "Sent only to a worker that announces the capability of the same name, which no worker of the baseline release does.",
  proof: "packages/db/src/sessions/release-follow-permissions.test.ts",
})) satisfies Accepted[];
