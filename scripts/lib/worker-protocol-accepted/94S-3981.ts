import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "/register-pending request: code-only check $.request<0>.confirm.options refine 42a6b693d0e12887 is new or changed; JSON Schema cannot show what it accepts",
    why: "no worker of the baseline release sends confirm",
    proof: "apps/worker/src/pending-requests.test.ts",
  },
  {
    problem:
      "  /pending-control response $.answers[].answer<0>.choice: the receiver refuses this key (additionalProperties: false)",
    why: "a choice is taken only for a request that was registered with confirm, by a worker that knows it",
    proof: "packages/db/src/sessions/mcp-confirms.test.ts",
  },
] satisfies Accepted[];
