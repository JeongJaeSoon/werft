import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  /append-events request $.events[]<1>.data.continues: the sender may send any value; the receiver does not accept every value",
    why: "no worker of the baseline release sends this key; a baseline control-host drops it from a newer worker's event and keeps the text",
    proof: "tests/worker-protocol-compat.test.ts",
  },
] satisfies Accepted[];
