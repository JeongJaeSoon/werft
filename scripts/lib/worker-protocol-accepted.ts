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
const AGENTS_MD_CLAIM = {
  why: 'The control-host puts `agents_md` in a claim\'s run config only for a worker that announced the `agents_md` capability, which the baseline worker cannot send. The test "a worker that did not announce agents_md is handed none, and its claim goes through" holds it.',
  proof: "packages/db/src/agents-md-preface.test.ts",
};
const AGENTS_MD_RESTORE = {
  why: "A restore config is a config the session row kept from before its model moved (`restoreRuntimesOf`); the claim adds `agents_md` to the run config alone, after those were stored, so no restore config carries it.",
  proof: "packages/platform/src/workers/worker-gateway.ts",
};
const AGENTS_MD_PREFACE = {
  why: "`preface` is a new key of the next input, which no worker parses strictly: the baseline worker drops the key before any check on what it holds runs.",
  proof: "packages/contracts/src/worker-protocol/index.ts",
};

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem:
      "/bootstrap-claim response $.runtime_config.agents_md: the receiver refuses this key (additionalProperties: false)",
    ...AGENTS_MD_CLAIM,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.runtime_config.agents_md refine f37d388058547c82 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_CLAIM,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.runtime_config.agents_md refine fb407f349c3dbde2 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_CLAIM,
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].agents_md: the receiver refuses this key (additionalProperties: false)",
    ...AGENTS_MD_RESTORE,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.restore_runtime_configs[].agents_md refine f37d388058547c82 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_RESTORE,
  },
  {
    problem:
      "/bootstrap-claim response: code-only check $.restore_runtime_configs[].agents_md refine fb407f349c3dbde2 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_RESTORE,
  },
  {
    problem:
      "/next-input response: code-only check $.input.preface.agents_md refine f37d388058547c82 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_PREFACE,
  },
  {
    problem:
      "/next-input response: code-only check $.input.preface.agents_md refine fb407f349c3dbde2 is new or changed; JSON Schema cannot show what it accepts",
    ...AGENTS_MD_PREFACE,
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
