import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  conversation-runtime/next-turn response $.turn<0>.draft_unclear_tasks: the receiver refuses this key (additionalProperties: false)",
    why: "handed only to a runtime that names it in takes",
    proof: "packages/platform/src/conversations/conversation-turns.test.ts",
  },
] satisfies Accepted[];
