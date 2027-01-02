import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "/private-repositories response $.every: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a worker whose request asks for `every`",
    proof: "apps/control-host/src/api/routes/workers/worker.test.ts",
  },
] satisfies Accepted[];
