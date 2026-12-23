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
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";
const CHECKS =
  "packages/platform/src/conversations/topic-session-checks.test.ts";
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const TOOLS =
  "packages/contracts/src/worker-protocol/conversation-runtime.test.ts";
const SIZED = "only a runtime that takes instructions_bytes is handed more";
const UNNAMED = "a runtime is given propose_routine only when it names it";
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
    problem: `  ${TURN}.decision_tools: the receiver's maxItems is 6; the sender's is 7`,
    why: UNNAMED,
    proof: TOOLS,
  },
  {
    problem: `  ${TURN}.decision_tools[]: the receiver refuses "propose_routine"`,
    why: UNNAMED,
    proof: TOOLS,
  },
  {
    problem: `  ${TURN}.follow_up_tools: ${UNKNOWN_KEY}`,
    why: UNTAKEN,
    proof: TURNS,
  },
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
];
