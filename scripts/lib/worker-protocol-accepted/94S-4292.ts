import type { Accepted } from "../worker-protocol-accepted.ts";

export default (
  [
    ["read-tool", 1],
    ["decision-tool", 1],
    ["follow-up-tool", 3],
    ["wait-tool", 4],
    ["scheduled-work-tool", 3],
    ["handoff-tool", 1],
  ] as const
).map(([route, branch]) => ({
  problem: `  conversation-runtime/${route} response $<${branch}>.error.type: the receiver refuses this key (additionalProperties: false)`,
  why: "sent only to a runtime whose call says that it reads an error's type",
  proof:
    "apps/control-host/src/api/routes/workers/conversation-runtime.test.ts",
})) satisfies Accepted[];
