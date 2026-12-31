import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  /append-events request $.events[]<5>.data.background: the sender may send any value; the receiver does not accept every value",
    why: "a result's data is open, so any key is named here; no released worker writes this one",
    proof: "apps/control-host/src/wiring/background-news.test.ts",
  },
] satisfies Accepted[];
