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
      "/bootstrap-claim response: code-only check $.workspace_restore.manifest_version refine 47a98df9d414da3a is new or changed; JSON Schema cannot show what it accepts",
    why: "workspace_restore is set only on a session whose context was restarted, and such a session is claimed only by a worker that announced workspace_restore; any other is told to wait (503, retryable) before a claim is built. The check is restore.manifest_version's, on a new top-level field.",
    proof: "packages/db/src/sessions/context-restart.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.workspace_restore.manifest_version refine e37c707f1fb28a39 is new or changed; JSON Schema cannot show what it accepts",
    why: "As the entry above: the second check of the same version id, behind the same workspace_restore wait.",
    proof: "packages/db/src/sessions/context-restart.test.ts",
  },
];
