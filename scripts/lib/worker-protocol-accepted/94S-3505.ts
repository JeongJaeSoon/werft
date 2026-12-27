import type { Accepted } from "../worker-protocol-accepted.ts";

// One line for each kind of event the request can carry.
export default Array.from({ length: 8 }, (_, kind) => ({
  problem: `  /append-events request $.events[]<${kind}>.masked_secrets: the sender may send any value; the receiver does not accept every value`,
  why: "no worker of the baseline release sends this key",
  proof: "apps/worker/src/event-publisher.test.ts",
})) satisfies Accepted[];
