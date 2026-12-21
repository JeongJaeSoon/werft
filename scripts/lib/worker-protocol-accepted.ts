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
const RETIRED_ENV = {
  why: 'A v0.6.15 control-host puts no user-variable field in a claim\'s run or restore configs, so the baseline worker\'s checks on it get no input. The test "no run or restore config of a claim carries env" holds it: expect(Object.keys(config)).not.toContain("env").',
  proof: "packages/platform/src/workers/worker-gateway-user-env.test.ts",
};

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem:
      "/pending-control request $.answers_after: the receiver's upper bound is 2147483647; the sender's is 9007199254740991",
    why: "A worker starts its cursor at 0 and moves it only to an answer sequence the server sent, which an int4 column holds; the baseline worker does the same.",
    proof: "apps/worker/src/pending-requests.test.ts",
  },
  {
    problem:
      "/register-pending request $.checkpoint.answers_through: the receiver's upper bound is 2147483647; the sender's is 9007199254740991",
    why: "The worker sends its answers_after cursor here, bounded as above.",
    proof: "apps/worker/src/pending-requests.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.runtime_config.env refine abfc3760714f77c6 changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.runtime_config.env{key} refine a471a339ea65b8f2 changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.runtime_config.env.* refine changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.restore_runtime_configs[].env refine abfc3760714f77c6 changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.restore_runtime_configs[].env{key} refine a471a339ea65b8f2 changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.restore_runtime_configs[].env.* refine changed or went away; JSON Schema cannot show what it accepted",
    ...RETIRED_ENV,
  },
];
