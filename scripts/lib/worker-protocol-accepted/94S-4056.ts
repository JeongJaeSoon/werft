import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  "read-tool response $<1>",
  "decision-tool response $<1>",
  "follow-up-tool response $<3>",
  "wait-tool response $<4>",
  "scheduled-work-tool response $<3>",
  "handoff-tool response $<1>",
].map((refusal) => ({
  problem: `  conversation-runtime/${refusal}.error: the receiver refuses this key (additionalProperties: false)`,
  why: "since v0.7.0 a runtime reads a refusal its own schema does not take by `conversationToolRefusalReadSchema`, which drops the field",
  proof: "apps/worker/src/conversation/turn-source.test.ts",
})) satisfies Accepted[];
