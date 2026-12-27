import type { Accepted } from "../worker-protocol-accepted.ts";

const REMINDING = "conversation-runtime/follow-up-tool response";

export default [
  `${REMINDING} $<0>.due_local`,
  `${REMINDING} $<0>.now_local`,
  `${REMINDING} $<3>.earliest_local`,
].map((field) => ({
  problem: `  ${field}: the receiver refuses this key (additionalProperties: false)`,
  why: "answered only to a runtime that says it takes it (`local_until`)",
  proof: "packages/platform/src/conversations/follow-up-tool.test.ts",
})) satisfies Accepted[];
