import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  /bootstrap-claim response $.workspace.repository<0>.contents_on_demand: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a worker that announced contents_on_demand",
    proof: "packages/platform/src/workers/claim-repositories.test.ts",
  },
] satisfies Accepted[];
