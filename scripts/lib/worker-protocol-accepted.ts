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
const EVENTS = "/append-events request $.events[]";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  ...[
    `${TURN}: ${NO_BRANCH}`,
    `  ${TURN}.telemetry: the receiver refuses this key (additionalProperties: false)`,
  ].map((problem) => ({
    problem,
    why: "handed only to a runtime that names it in takes",
    proof:
      "apps/control-host/src/api/routes/workers/conversation-runtime.test.ts",
  })),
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
];
