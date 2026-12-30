import type { Accepted } from "../worker-protocol-accepted.ts";

const capabilities = ["/bootstrap-claim", "/pending-control"].flatMap((route) =>
  ["user_env", "engine_settings"].map((key) => ({
    problem: `${route} request $.capabilities.${key}: the receiver refuses this key (additionalProperties: false)`,
    why: "no worker of a release in the support window announces this key",
    proof: "apps/worker/src/gateway-client-trust-fallback.test.ts",
  })),
);

export default [
  ...capabilities,
  {
    problem: "/session-allow: the route is gone",
    why: "every worker in the support window asks /allow-check",
    proof: "apps/worker/src/worker-host-contract.test.ts",
  },
  {
    problem: "/request-park: the route is gone",
    why: "no worker of any release calls it",
    proof: "apps/worker/src/worker-host-contract.test.ts",
  },
] satisfies Accepted[];
