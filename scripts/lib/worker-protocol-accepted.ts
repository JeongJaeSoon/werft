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

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem: `${TURN}: no branch of the receiver's union accepts the sender; the closest one refuses:`,
    why: "the lines under it",
    proof: TURNS,
  },
  {
    problem: `  ${TURN}.tasks_read_files: the receiver refuses this key (additionalProperties: false)`,
    why: "handed only to a runtime that names it in takes",
    proof: TURNS,
  },
  {
    problem: `  ${TURN}.handoff_tools: the receiver refuses this key (additionalProperties: false)`,
    why: "handed only to a runtime that names it in takes",
    proof: TURNS,
  },
];
