import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "/told-errors request $.max: the sender may send any value; the receiver does not accept every value",
    why: "no released worker sends this key",
    proof: "packages/db/src/sessions/told-errors.test.ts",
  },
  {
    problem:
      "/told-errors response $.errors: the receiver's maxItems is 50; the sender's is 1000",
    why: "more than 50 are sent only to a worker whose request names `max`",
    proof: "packages/db/src/sessions/told-errors.test.ts",
  },
] satisfies Accepted[];
