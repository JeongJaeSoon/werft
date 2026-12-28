import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  conversation-runtime/next-turn response $.turn<0>.left_out_tools: the receiver refuses this key (additionalProperties: false)",
    why: "put only in a turn for a runtime that names it in `takes`",
    proof: "packages/platform/src/conversations/conversation-turns.test.ts",
  },
] satisfies Accepted[];
