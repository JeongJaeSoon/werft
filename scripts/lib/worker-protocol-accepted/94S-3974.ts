import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem:
      "  conversation-runtime/next-turn response $.turn<0>.engine_telemetry: the receiver refuses this key (additionalProperties: false)",
    why: "sent only to a runtime that says it takes it (`takes`)",
    proof:
      "apps/control-host/src/api/routes/workers/conversation-runtime.test.ts",
  },
] satisfies Accepted[];
