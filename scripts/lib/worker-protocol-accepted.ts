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
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const DECIDED = "conversation-runtime/decision-tool response $<1>";
const DECISIONS =
  "packages/platform/src/conversations/conversation-read-tools.test.ts";
const EVENTS = "/append-events request $.events[]";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  ...["<1>", "<2>"].flatMap((branch) =>
    [
      `${EVENTS}${branch}: ${NO_BRANCH}`,
      `  ${EVENTS}${branch}.data.provider_message_id: the sender may send any value; the receiver does not accept every value`,
    ].map((problem) => ({
      problem,
      why: "a worker writes an answer's event with its own three keys; the control-host adds this one",
      proof: "packages/adapters/runtimes/claude/src/mapper.test.ts",
    })),
  ),
  ...["runtime_config", "restore_runtime_configs[]"].map((config) => ({
    problem: `/bootstrap-claim response $.${config}.follow_user_language: the receiver refuses this key (additionalProperties: false)`,
    why: "sent only to a worker that announces follow_user_language",
    proof:
      "packages/platform/src/workers/worker-gateway-response-language.test.ts",
  })),
  ...["runtime_config", "restore_runtime_configs[]"].map((config) => ({
    problem: `/bootstrap-claim response $.${config}.session_allow_rules: the receiver refuses this key (additionalProperties: false)`,
    why: "set on the running config alone, for a worker that announces session_allow_rules",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  })),
  ...["runtime_config", "restore_runtime_configs[]"].map((config) => ({
    problem: `/bootstrap-claim response $.${config}.workspace_mcp_sign_in_again: the receiver refuses this key (additionalProperties: false)`,
    why: "sent only to a worker that announced the capability of that name, and in no restore config",
    proof: "packages/platform/src/workers/worker-gateway-workspace-mcp.test.ts",
  })),
  {
    problem: `${TURN}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: TURNS,
  },
  ...["wait_tools", "hide_ask"].map((field) => ({
    problem: `  ${TURN}.${field}: the receiver refuses this key (additionalProperties: false)`,
    why: "handed only to a runtime that names it in takes",
    proof: TURNS,
  })),
  {
    problem: `${DECIDED}: ${NO_BRANCH}`,
    why: "the two lines under it",
    proof: DECISIONS,
  },
  ...["results_in_thread", "results_in_channel"].map((reason) => ({
    problem: `  ${DECIDED}.reason: the receiver refuses "${reason}"`,
    why: "answered only to a propose_routine that says results_in, which that worker never sends",
    proof: DECISIONS,
  })),
  {
    problem: `  ${TURN}.telemetry: the receiver refuses this key (additionalProperties: false)`,
    why: "handed only to a runtime that names it in takes",
    proof:
      "apps/control-host/src/api/routes/workers/conversation-runtime.test.ts",
  },
];
