import type { Accepted } from "../worker-protocol-accepted.ts";

const why =
  "no released worker sends a `workload_identity` credential: each claims with its launch's nonce";
const proof = "apps/control-host/src/api/worker-pods.test.ts";

export default [
  {
    problem:
      '  /bootstrap-claim request $.credential<1>: the receiver requires "launch"; the sender may leave it out',
    why,
    proof,
  },
  {
    problem:
      "  /bootstrap-claim request $.credential<1>.launch: the sender may send any value; the receiver does not accept every value",
    why,
    proof,
  },
] satisfies Accepted[];
