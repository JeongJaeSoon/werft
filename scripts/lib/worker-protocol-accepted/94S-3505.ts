import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  // One line for each kind of event the request can carry.
  ...Array.from({ length: 8 }, (_, kind) => ({
    problem: `  /append-events request $.events[]<${kind}>.masked_secrets: the sender may send any value; the receiver does not accept every value`,
    why: "no worker of the baseline release sends this key",
    proof: "apps/worker/src/event-publisher.test.ts",
  })),
  {
    problem:
      "/bootstrap-claim response $.grants[].folder: the receiver refuses this key (additionalProperties: false)",
    why: "a grant that names a folder is handed only to a worker that announces grant_folder",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
] satisfies Accepted[];
