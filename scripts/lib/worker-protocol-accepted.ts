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
const REFUSAL = "conversation-runtime/decision-tool response $<1>";
const READ = "conversation-runtime/read-tool response $<1>";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";
const CHECKS =
  "packages/platform/src/conversations/topic-session-checks.test.ts";
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const TOOLS =
  "packages/contracts/src/worker-protocol/conversation-runtime.test.ts";
const SIZED = "only a runtime that takes instructions_bytes is handed more";
const UNNAMED =
  "a runtime is given a decision tool past the first four only when it names it";
const UNTAKEN = "handed only to a runtime that names it in takes";
const UNKNOWN_KEY =
  "the receiver refuses this key (additionalProperties: false)";

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem: `${TURN}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: CHECKS,
  },
  {
    problem: `  ${TURN}.fresh_input.text: the receiver's maxLength is 32000; the sender's is 152000`,
    why: SIZED,
    proof: CHECKS,
  },
  {
    problem: `  ${TURN}.decision_tools: the receiver's maxItems is 6; the sender's is 8`,
    why: UNNAMED,
    proof: TOOLS,
  },
  ...["propose_routine", "report_channel"].map((tool) => ({
    problem: `  ${TURN}.decision_tools[]: the receiver refuses "${tool}"`,
    why: UNNAMED,
    proof: TOOLS,
  })),
  ...["follow_up_tools", "channel_read_tools"].map((field) => ({
    problem: `  ${TURN}.${field}: ${UNKNOWN_KEY}`,
    why: UNTAKEN,
    proof: TURNS,
  })),
  {
    problem: `  ${TURN}.instructions_notice: ${UNKNOWN_KEY}`,
    why: UNTAKEN,
    proof: CHECKS,
  },
  {
    problem: `  ${TURN}.instructions_bytes: ${UNKNOWN_KEY}`,
    why: UNTAKEN,
    proof: CHECKS,
  },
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
  {
    problem: `${REFUSAL}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: TOOLS,
  },
  ...[
    "bad_schedule",
    "unknown_server",
    "look_around_not_here",
    "sharing_unconfirmed",
  ].map((reason) => ({
    problem: `  ${REFUSAL}.reason: the receiver refuses "${reason}"`,
    why: `only a propose_routine decision is refused with it, and ${UNNAMED}`,
    proof: TOOLS,
  })),
  {
    problem:
      "/bootstrap-claim response $.runtime_config.classifier_park: the receiver refuses this key (additionalProperties: false)",
    why: "Set only for a worker that announced `classifier_park`, which a baseline worker cannot send; without it the claim leaves the key out and the worker declines a park while a refused call waits, as before.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].classifier_park: the receiver refuses this key (additionalProperties: false)",
    why: "Restore configs are rebuilt from the session's spec and stored legacy configs, never from a claim's runtime_config, and `classifier_park` is added only to the claim's own runtime_config for a worker that announced it; a baseline worker cannot send that capability.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.grants[].refused_call: the receiver refuses this key (additionalProperties: false)",
    why: "A grant that carries it is left out of the claim whole unless the worker announced `classifier_park`, which a baseline worker cannot send; its claim holds the same grants as before.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/next-input response: code-only check $.stop_background_for catch is new or changed; JSON Schema cannot show what it accepts",
    why: "A baseline worker does not know the key and drops it: the response object is not strict. It stops its background work for `stop_background` as before, and says the reason it knows.",
    proof: "packages/contracts/src/worker-protocol/next-input.test.ts",
  },
  {
    problem:
      "/next-input response: code-only check $.input.refused_calls[].outcome catch is new or changed; JSON Schema cannot show what it accepts",
    why: "A baseline worker does not know the key and drops it: neither the input nor a refused call is a strict object. The catch runs only in a worker that has it, and there a value it does not know leaves the refusal standing.",
    proof: "packages/contracts/src/worker-protocol/next-input.test.ts",
  },
];
