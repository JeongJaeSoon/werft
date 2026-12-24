import type { HiddenAgentRefs } from "../api/agent-refs.ts";

/** For a route test whose callers are told of every agent. */
export const everyAgentTold: HiddenAgentRefs = async () => ({
  agentIds: new Set(),
  releaseIds: new Set(),
});
