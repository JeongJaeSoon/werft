/**
 * Differences from the worker protocol baseline that do not break a worker of
 * that release, each with the test that shows why. `problem` is the
 * contract test's line, word for word; `proof` is a repository path.
 *
 * Example: a field a control-host adds to a strict response object only for
 * workers that announce a capability the baseline worker cannot send, proved
 * by the gateway test that leaves it out without that capability.
 *
 * Refreshing the baseline turns entries stale; the contract test then fails
 * until they are removed.
 */
const TURN = "conversation-runtime/next-turn response $.turn<0>";
const READ = "conversation-runtime/read-tool response $<1>";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const TOOLS =
  "packages/contracts/src/worker-protocol/conversation-runtime.test.ts";
const UNNAMED =
  "a runtime is given a decision tool past the first four only when it names it";
const UNTAKEN = "handed only to a runtime that names it in takes";

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem: `${TURN}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: TURNS,
  },
  {
    problem: `  ${TURN}.decision_tools: the receiver's maxItems is 7; the sender's is 8`,
    why: UNNAMED,
    proof: TOOLS,
  },
  {
    problem: `  ${TURN}.decision_tools[]: the receiver refuses "report_channel"`,
    why: UNNAMED,
    proof: TOOLS,
  },
  {
    problem: `  ${TURN}.channel_read_tools: the receiver refuses this key (additionalProperties: false)`,
    why: UNTAKEN,
    proof: TURNS,
  },
  ...["runtime_config", "restore_runtime_configs[]"].map((config) => ({
    problem: `/bootstrap-claim response $.${config}.workspace_mcp_sign_in_again: the receiver refuses this key (additionalProperties: false)`,
    why: "sent only to a worker that announced the capability of that name, and in no restore config",
    proof: "packages/platform/src/workers/worker-gateway-workspace-mcp.test.ts",
  })),
  {
    problem: `${READ}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: TURNS,
  },
  ...[
    "private_elsewhere",
    "not_in_channel",
    "outsiders_here",
    "channel_off",
    "sharing_unconfirmed",
    "search_off",
    "search_call_again",
    "search_rate_limited",
  ].map((reason) => ({
    problem: `  ${READ}.reason: the receiver refuses "${reason}"`,
    why: `only a read of another channel is refused with it, and channel_read_tools is ${UNTAKEN}`,
    proof: TURNS,
  })),
];
