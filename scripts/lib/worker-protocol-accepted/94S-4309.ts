import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  conversation-runtime/next-turn response $.turn<0>.reply_calls_asker: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a runtime that names it in takes",
    proof: "packages/platform/src/conversations/conversation-turns.test.ts",
  },
] satisfies Accepted[];
