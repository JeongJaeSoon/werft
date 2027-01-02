import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "conversation-runtime/next-turn request $.first_poll: the receiver refuses this key (additionalProperties: false)",
    why: "no released runtime ever sent it",
    proof: "apps/worker/src/conversation/turn-source.test.ts",
  },
] satisfies Accepted[];
