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
    problem: 'error $.error.code: the receiver refuses "LAST_ADMIN"',
    why: "Only PATCH /v1/members/{user_id} and POST /v1/members/{user_id}/disable answer it (409), public /v1 routes for a signed-in admin; no worker route answers it and a worker never calls those.",
    proof: "apps/control-host/src/api/routes/access-control/members.test.ts",
  },
  {
    problem:
      '/bootstrap-claim response $.runtime_config.extensions[].name: the receiver requires pattern "^[a-z0-9][a-z0-9-]{0,63}$"; the sender\'s is "^(?:[a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$"',
    why: "A name with a colon is a repository skill's `<source>:<name>`, pinned only by a session that a worker claims after announcing `qualified_extension_names`, which a baseline worker cannot send; the claim refuses any other worker before anything is bound or rotated. A restore config carries the same session's pins.",
    proof: "packages/db/src/env-variables.integration.test.ts",
  },
  {
    problem:
      '/bootstrap-claim response $.restore_runtime_configs[].extensions[].name: the receiver requires pattern "^[a-z0-9][a-z0-9-]{0,63}$"; the sender\'s is "^(?:[a-z0-9][a-z0-9-]{0,62}:)?[a-z0-9][a-z0-9-]{0,63}$"',
    why: "A name with a colon is a repository skill's `<source>:<name>`, pinned only by a session that a worker claims after announcing `qualified_extension_names`, which a baseline worker cannot send; the claim refuses any other worker before anything is bound or rotated. A restore config carries the same session's pins.",
    proof: "packages/db/src/env-variables.integration.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.runtime_config.extensions[].plugin_name: the receiver refuses this key (additionalProperties: false)",
    why: "A `plugin_name` is handed only to a worker that announced `renamed_extension_plugins`, which a baseline worker cannot send; a claim that would carry one refuses any other worker (503, retryable) before anything is bound or rotated. A restore config carries the same session's pins.",
    proof: "packages/db/src/extensions/skills/plugin-names-claim.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].extensions[].plugin_name: the receiver refuses this key (additionalProperties: false)",
    why: "A `plugin_name` is handed only to a worker that announced `renamed_extension_plugins`, which a baseline worker cannot send; a claim that would carry one refuses any other worker (503, retryable) before anything is bound or rotated. A restore config carries the same session's pins.",
    proof: "packages/db/src/extensions/skills/plugin-names-claim.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.runtime_config.classifier_approval: the receiver refuses this key (additionalProperties: false)",
    why: "Set only for a worker that announced `classifier_approval`, which a baseline worker cannot send; without it the claim leaves the key out and the worker refuses auto mode's blocked calls as before.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].classifier_approval: the receiver refuses this key (additionalProperties: false)",
    why: "Restore configs are rebuilt from the session's spec and stored legacy configs, never from a claim's runtime_config, and `classifier_approval` is added only to the claim's own runtime_config for a worker that announced it; a baseline worker cannot send that capability.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.grants[].policy_digest: the receiver refuses this key (additionalProperties: false)",
    why: "Set only for a worker that announced `grant_policy`, which a baseline worker cannot send; without it each grant goes out as before, with no policy digest.",
    proof: "packages/platform/src/workers/worker-gateway-remember.test.ts",
  },
  {
    problem:
      "/checkpoint-request response $<1>: no branch of the receiver's union accepts the sender; the closest one refuses:",
    why: "A blocked answer to a refused preparation repeats the reason the worker itself sent; a baseline worker never sends `workspace_too_large`, so it is never answered with it.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  {
    problem:
      '/bootstrap-claim response $.runtime_config.project_settings<1>: the receiver requires "claude_md"; the sender may leave it out',
    why: "The switch is named `repository_instructions` only for a worker that announced the `repository_instructions` capability, which a baseline worker cannot send; every other worker is handed `claude_md`, the one key it parses, with the same value. A restore config carries the same session's settings, renamed the same way.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  {
    problem:
      '  /checkpoint-request response $<1>.reason: the receiver refuses "workspace_too_large"',
    why: "A blocked answer to a refused preparation repeats the reason the worker itself sent; a baseline worker never sends `workspace_too_large`, so it is never answered with it.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.runtime_config.project_settings<1>.repository_instructions: the receiver refuses this key (additionalProperties: false)",
    why: "The switch is named `repository_instructions` only for a worker that announced the `repository_instructions` capability, which a baseline worker cannot send; every other worker is handed `claude_md`, the one key it parses, with the same value. A restore config carries the same session's settings, renamed the same way.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  {
    problem:
      '/bootstrap-claim response $.restore_runtime_configs[].project_settings<1>: the receiver requires "claude_md"; the sender may leave it out',
    why: "The switch is named `repository_instructions` only for a worker that announced the `repository_instructions` capability, which a baseline worker cannot send; every other worker is handed `claude_md`, the one key it parses, with the same value. A restore config carries the same session's settings, renamed the same way.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  {
    problem:
      "/bootstrap-claim response $.restore_runtime_configs[].project_settings<1>.repository_instructions: the receiver refuses this key (additionalProperties: false)",
    why: "The switch is named `repository_instructions` only for a worker that announced the `repository_instructions` capability, which a baseline worker cannot send; every other worker is handed `claude_md`, the one key it parses, with the same value. A restore config carries the same session's settings, renamed the same way.",
    proof: "packages/platform/src/workers/worker-gateway.test.ts",
  },
  ...[
    "/finalize request $.terminal.context: no branch of the receiver's union accepts the sender; the closest one refuses:",
    "  /finalize request $.terminal.context: the sender may send any value; the receiver does not accept every value",
    "/finalize request $.terminal.phases_ms: the sender may send any value; the receiver does not accept every value",
  ].map((problem) => ({
    problem,
    why: "A worker of the baseline release builds its finalize terminal from status, reason, result, usage and cost_usd alone, never `context` or `phases_ms`; the golden finalize bodies at that release pin exactly those keys. A newer worker sends them in the shape this control-host accepts.",
    proof: "apps/worker/src/worker-host.golden.test.ts",
  })),
];
