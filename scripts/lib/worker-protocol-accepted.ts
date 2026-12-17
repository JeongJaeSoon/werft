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
];
