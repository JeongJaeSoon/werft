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
export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem:
      "/pending-control response $.control<0>: no branch of the receiver's union accepts the sender; the closest one refuses:",
    why: "The line above the next entry's: the only branch it names is the `boundary_stop` kind, which a baseline worker is never sent.",
    proof: "packages/db/src/sessions/boundary-stop.test.ts",
  },
  {
    problem:
      '  /pending-control response $.control<0>.kind: the receiver refuses "boundary_stop"',
    why: "The poll hands a `boundary_stop` only to a worker whose request announced the `boundary_stop` capability, which the baseline worker's strict capabilities schema cannot send; an ask open for such a worker is declined at its poll and its turn runs on.",
    proof: "packages/db/src/sessions/boundary-stop.test.ts",
  },
];
