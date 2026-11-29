/**
 * Baselines and no-move lists for the dependency-direction rules in
 * tests/architecture.test.ts.
 *
 * Each baseline is today's violations, written down as they are. It only
 * shrinks: a PR that removes a violation deletes (or lowers) its entry, and a
 * violation missing from the list fails the test. Nothing is ever added:
 * .github/scripts/baseline-ratchet.ts fails a pull request whose list is
 * longer than its base's, unless the PR carries the baseline-grows label.
 * A move PR that only changes a path rewrites the key; it does not add one.
 * The one exception is a move that brings files a rule did not read into its
 * view: what they already did is written down then, under a comment that
 * says so.
 *
 * Keys are paths under packages/platform/src with "/" separators unless the
 * entry says otherwise. A pair is "<importing file> -> <imported file>". A
 * count is the number of occurrences in the file.
 */
export type Baseline = {
  /** A2: (file, target) pairs where a domain imports another domain's internals. */
  crossDomainImports: readonly string[];
  /**
   * L1: (file, target) pairs where a Kiel domain imports a Wache domain, both
   * written from the repository root.
   */
  kielToWacheImports: readonly string[];
  /** A4: contracts classes, async functions and handler-named exports, per "<file> <kind>". */
  contractsBehaviour: Readonly<Record<string, number>>;
  /** R4: platform surface/ <-> action/ imports, as pairs. */
  surfaceActionImports: readonly string[];
  /** R7: `fetch` references (call, typeof, default) per platform file. */
  directFetch: Readonly<Record<string, number>>;
  /** R8: platform files whose path has a "slack" segment. */
  slackFiles: readonly string[];
  /** R8: exported names containing "slack" per platform file. */
  slackExports: Readonly<Record<string, number>>;
  /**
   * Test files whose relative import leaves their package, as
   * "<test file> -> <specifier>" with the file written from the repository root.
   */
  testRelativeImports: readonly string[];
  /**
   * Imports of a package the importing workspace's package.json does not
   * declare where the file needs it, as "<file> -> <specifier>" with the file
   * written from the repository root.
   */
  undeclaredImports: readonly string[];
};

export const baseline: Baseline = {
  crossDomainImports: [
    "action/change-request/push-decision.ts -> decision/push-approvability.ts",
    // Files that sat directly under packages/db/src, which A2 does not read,
    // until they moved into the domain that owns them, and the domain files
    // that imported them there.
    "packages/db/src/access-control/action-notices.ts -> surface/link-posting.ts",
    "packages/db/src/access-control/agent-admins.ts -> agents/agents.ts",
    "packages/db/src/access-control/login-providers.ts -> sessions/installation-settings.ts",
    "packages/db/src/access-control/login-settings.ts -> sessions/installation-settings.ts",
    "packages/db/src/access-control/member-teams.ts -> limits/budget-accounts.ts",
    "packages/db/src/access-control/slack-settings.ts -> sessions/installation-settings.ts",
    "packages/db/src/access-control/surface-bindings.ts -> sessions/emergency-stop.ts",
    "packages/db/src/action/pull-request-settings.ts -> agents/agents.ts",
    "packages/db/src/action/push-requests.ts -> access-control/action-notices.ts",
    "packages/db/src/action/push-requests.ts -> github/github-settings.ts",
    "packages/db/src/agents/agent-summaries.ts -> access-control/administers.ts",
    "packages/db/src/agents/agent-summaries.ts -> access-control/session-shares.ts",
    "packages/db/src/agents/agent-summaries.ts -> sessions/pending-status.ts",
    "packages/db/src/agents/agents.ts -> access-control/administers.ts",
    "packages/db/src/agents/agents.ts -> access-control/agent-admins.ts",
    "packages/db/src/agents/agents.ts -> access-control/agent-identities.ts",
    "packages/db/src/agents/agents.ts -> access-control/api-keys.ts",
    "packages/db/src/agents/agents.ts -> surface/slack-apps.ts",
    "packages/db/src/checkpoints/checkpoint-store.ts -> sessions/resume-control.ts",
    "packages/db/src/checkpoints/checkpoint-store.ts -> sessions/worker-unit-of-work.ts",
    "packages/db/src/conversations/judgment-buffer.ts -> agents/agents.ts",
    "packages/db/src/extensions/bundles/extension-bundles.ts -> agents/agents.ts",
    "packages/db/src/extensions/mcp/agent-workspace-mcp.ts -> agents/agents.ts",
    "packages/db/src/github/agent-github.ts -> agents/agents.ts",
    "packages/db/src/github/agent-github.ts -> sessions/postgres-unit-of-work.ts",
    "packages/db/src/github/catalog-repositories.ts -> sessions/installation-settings.ts",
    "packages/db/src/github/github-webhook-settings.ts -> sessions/installation-settings.ts",
    "packages/db/src/limits/conversation-calls.ts -> conversations/deleted-sources.ts",
    "packages/db/src/limits/conversation-calls.ts -> conversations/session-work.ts",
    "packages/db/src/limits/conversation-calls.ts -> surface/conversation-replies.ts",
    "packages/db/src/limits/exchange-budget.ts -> sessions/session-events.ts",
    "packages/db/src/scheduler/launch-quarantine.ts -> sessions/resume-control.ts",
    "packages/db/src/scheduler/scheduler-store.ts -> sessions/control-unit-of-work.ts",
    "packages/db/src/scheduler/scheduler-store.ts -> sessions/worker-unit-of-work.ts",
    "packages/db/src/sessions/control-unit-of-work.ts -> agents/rename-control.ts",
    "packages/db/src/sessions/cut-off-input.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/cut-off-input.ts -> conversations/deleted-sources.ts",
    "packages/db/src/sessions/cut-off-input.ts -> conversations/input-texts.ts",
    "packages/db/src/sessions/emergency-stop.ts -> action/push-intents.ts",
    "packages/db/src/sessions/emergency-stop.ts -> surface/slack-input-holds.ts",
    "packages/db/src/sessions/installation-settings.ts -> secrets/secret-values.ts",
    "packages/db/src/sessions/pending-requests.ts -> action/push-requests.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/administers.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/agent-caller-limits.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/credential-bindings.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/env-variables.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/session-shares.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> agents/agents.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> agents/release-labels.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> checkpoints/checkpoint-runtime.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> extensions/mcp/agent-workspace-mcp.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> github/github-settings.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> limits/exchange-budget.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> limits/workspace-limit.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> surface/emergency-stop-hold.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> surface/m1-judgments.ts",
    "packages/db/src/sessions/recovery-control.ts -> surface/emergency-stop-hold.ts",
    "packages/db/src/sessions/settings-document.ts -> github/catalog-repositories.ts",
    "packages/db/src/sessions/settings-document.ts -> secrets/secret-values.ts",
    "packages/db/src/sessions/stop-control.ts -> surface/slack-thread-status.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/agent-caller-limits.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/env-variables.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/model-cut-notices.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> action/push-intents.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> checkpoints/checkpoint-runtime.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> github/mcp-egress.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> limits/provider-exchanges.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> scheduler/launch-quarantine.ts",
    "packages/db/src/surface/conversation-routes.ts -> sessions/postgres-unit-of-work.ts",
    "packages/db/src/surface/slack-outbox.ts -> action/push-requests.ts",
    "packages/db/src/surface/slack-outbox.ts -> agents/agents.ts",
    "packages/db/src/usage/metrics-reader.ts -> sessions/input-limits.ts",
    "packages/db/src/usage/usage-reader.ts -> sessions/input-limits.ts",
  ],
  kielToWacheImports: [
    // What the code held when L1 came in, after the db root move: each pair
    // is a Wache file a Kiel file loads, or one that declares a name it uses.
    "packages/contracts/src/api/pending.ts -> packages/contracts/src/surface/present-action.ts",
    "packages/contracts/src/api/push-request.ts -> packages/contracts/src/surface/present-action.ts",
    "packages/db/src/action/pull-request-drain.ts -> packages/platform/src/surface/action-notice.ts",
    "packages/db/src/action/push-follow-ups.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/action/push-follow-ups.ts -> packages/db/src/conversations/turn-sources.ts",
    "packages/db/src/limits/conversation-calls.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/limits/conversation-calls.ts -> packages/db/src/conversations/session-work.ts",
    "packages/db/src/limits/conversation-calls.ts -> packages/db/src/surface/conversation-replies.ts",
    "packages/db/src/limits/conversation-calls.ts -> packages/platform/src/conversations/source-sets.ts",
    "packages/db/src/sessions/cut-off-input.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/sessions/cut-off-input.ts -> packages/db/src/conversations/input-texts.ts",
    "packages/db/src/sessions/cut-off-input.ts -> packages/platform/src/conversations/source-sets.ts",
    "packages/db/src/sessions/emergency-stop.ts -> packages/db/src/surface/slack-input-holds.ts",
    "packages/db/src/sessions/emergency-stop.ts -> packages/platform/src/surface/ports/surface-binding-store.ts",
    "packages/db/src/sessions/parked-group.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/parked-group.ts -> packages/db/src/conversations/turn-sources.ts",
    "packages/db/src/sessions/pending-requests.ts -> packages/contracts/src/surface/present-action.ts",
    "packages/db/src/sessions/pending-requests.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/sessions/pending-requests.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/conversations/slack-turn-inputs.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/conversations/turn-sources.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/surface/emergency-stop-hold.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/db/src/surface/m1-judgments.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> packages/platform/src/conversations/source-sets.ts",
    "packages/db/src/sessions/private-channel-scope.ts -> packages/db/src/conversations/conversation-store.ts",
    "packages/db/src/sessions/private-channel-scope.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/private-channel-scope.ts -> packages/platform/src/surface/ports/surface-binding-store.ts",
    "packages/db/src/sessions/recovery-control.ts -> packages/db/src/surface/emergency-stop-hold.ts",
    "packages/db/src/sessions/source-deletion.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/sessions/source-deletion.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/stop-control.ts -> packages/db/src/surface/slack-thread-status.ts",
    "packages/db/src/sessions/task-close.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/sessions/task-close.ts -> packages/db/src/conversations/session-work.ts",
    "packages/db/src/sessions/tool-call-pages.ts -> packages/db/src/conversations/deleted-sources.ts",
    "packages/db/src/sessions/tool-call-pages.ts -> packages/db/src/conversations/index.ts",
    "packages/platform/src/action/change-request/push-decision.ts -> packages/contracts/src/surface/present-action.ts",
    "packages/platform/src/decision/push-approvability.ts -> packages/contracts/src/surface/present-action.ts",
    "packages/platform/src/limits/conversation-calls.ts -> packages/platform/src/conversations/conversation-tasks.ts",
    "packages/platform/src/limits/conversation-calls.ts -> packages/platform/src/conversations/index.ts",
    "packages/platform/src/limits/ports/conversation-call-store.ts -> packages/platform/src/conversations/conversation-tasks.ts",
    "packages/platform/src/limits/ports/conversation-call-store.ts -> packages/platform/src/conversations/index.ts",
    "packages/platform/src/sessions/ports/session-unit-of-work.ts -> packages/platform/src/conversations/index.ts",
    "packages/platform/src/sessions/ports/session-unit-of-work.ts -> packages/platform/src/conversations/source-sets.ts",
    "packages/platform/src/sessions/session-service.ts -> packages/platform/src/conversations/index.ts",
    "packages/platform/src/sessions/session-service.ts -> packages/platform/src/conversations/source-sets.ts",
  ],
  contractsBehaviour: {},
  surfaceActionImports: [],
  directFetch: {},
  slackFiles: [],
  slackExports: {
    "access-control/agent-identity-service.ts": 1,
    "access-control/policy.ts": 2,
    "access-control/ports/agent-identity-store.ts": 2,
    "access-control/ports/workspace-settings.ts": 1,
  },
  testRelativeImports: [
    // The package entry that exports this (`@werft-ai/react/components`)
    // loads Radix, which decides at import time whether a DOM exists. This
    // test registers none, so going through it leaves every later DOM test in
    // the same process without its portals.
    "apps/web/src/i18n/i18n.test.ts -> ../../../../packages/react/src/components/operations/messages.ts",
    "apps/worker/src/workspace-storage-declaration.integration.test.ts -> ../../../packages/adapters/execution/kubernetes/src/specs.ts",
    "apps/worker/src/workspace-storage-declaration.integration.test.ts -> ../../control-host/src/scheduler/config.ts",
    "packages/sdk/src/client.test.ts -> ../../../docs/openapi.json",
  ],
  undeclaredImports: [
    // apps/worker/Dockerfile copies this file over src/index.ts together with
    // variants/codex_app_server.package.json over package.json, and that
    // manifest declares the engine. The checked-in manifest is the Claude
    // image's and names one engine.
    "packages/adapters/runtimes/registry/variants/codex_app_server.ts -> @werft-ai/runtime-codex",
    // Migration tooling under src that only packages/db/scripts and tests
    // load. drizzle-kit is a devDependency; as a dependency every image that
    // installs db would carry it.
    "packages/db/src/migration-folder.ts -> drizzle-kit/api",
    "packages/db/src/schema-drift.ts -> drizzle-kit/api",
    // The `bun test` preload, a test-only file whose path is fixed (below).
    "packages/db/src/testing/pglite-release.ts -> @electric-sql/pglite",
  ],
};

/**
 * The product files left directly under packages/db/src, which A2 does not
 * read: the package entry, the schema drizzle-kit reads, the path-fixed
 * exports and what they load, the migration tooling, and helpers every domain
 * uses. Any other file goes into the domain that owns it
 * (scripts/move-module-folders.ts). Paths are from the repository root.
 */
export const dbRootFiles: readonly string[] = [
  "packages/db/src/control-shared.ts",
  "packages/db/src/cursors.ts",
  "packages/db/src/db-clock.ts",
  "packages/db/src/index.ts",
  "packages/db/src/migrate.ts",
  "packages/db/src/migration-folder.ts",
  "packages/db/src/migration-head.ts",
  "packages/db/src/migration-journal.ts",
  "packages/db/src/migration-safety.ts",
  "packages/db/src/pool.ts",
  "packages/db/src/queries.ts",
  "packages/db/src/request-deadline.ts",
  "packages/db/src/schema-drift.ts",
  "packages/db/src/schema.ts",
  "packages/db/src/soft-delete.ts",
  "packages/db/src/sql-literals.ts",
  "packages/db/src/statement-rows.ts",
  "packages/db/src/succeeded-receipt.ts",
];

/**
 * Files that other things name by path, so a PR may edit them but not move or
 * delete them. A moved file breaks a package
 * `exports` subpath, the test preload, an image-prune keep list, a CLI the
 * deploy files run, or a test that asserts the path. Paths are from the
 * repository root. When a reference itself is updated in the same PR, update
 * this list in that PR too.
 */
export const pathFixed: readonly string[] = [
  // package.json `exports` subpaths of the packages the moves touch
  "packages/contracts/src/shared/agent-card.ts",
  "packages/contracts/src/shared/execution.ts",
  "packages/contracts/src/shared/settings.ts",
  "packages/db/src/migrate.ts",
  "packages/db/src/pool.ts",
  "packages/db/src/testing/checkpoints.ts",
  "packages/db/src/testing/decision-model.ts",
  "packages/db/src/testing/fixture-team.ts",
  "packages/db/src/testing/launches.ts",
  "packages/db/src/testing/login-provider.ts",
  "packages/db/src/testing/member-manage-allow.ts",
  "packages/db/src/testing/retired-catalog.ts",
  "packages/db/src/testing/setup-link.ts",
  "packages/db/src/testing/spec-pins.ts",
  "packages/platform/src/testing/agent-welcomable-contract.ts",
  "packages/platform/src/testing/approvable-contract.ts",
  "packages/platform/src/testing/catalog-fakes.ts",
  "packages/platform/src/testing/channel-joinable-contract.ts",
  "packages/platform/src/testing/channel-kind-readable-contract.ts",
  "packages/platform/src/testing/checkpoints.ts",
  "packages/platform/src/testing/commentable-contract.ts",
  "packages/platform/src/testing/conversation-turn-queue-contract.ts",
  "packages/platform/src/testing/delivery-contract.ts",
  "packages/platform/src/testing/execution-backend-contract.ts",
  "packages/platform/src/testing/forge-contract-subject.ts",
  "packages/platform/src/testing/github-fakes.ts",
  "packages/platform/src/testing/notifiable-contract.ts",
  "packages/platform/src/testing/pull-request-mergeable-contract.ts",
  "packages/platform/src/testing/pull-request-readable-contract.ts",
  "packages/platform/src/testing/pull-request-writable-contract.ts",
  "packages/platform/src/testing/pushable-contract.ts",
  "packages/platform/src/testing/refusal.ts",
  "packages/platform/src/testing/repository-readable-contract.ts",
  "packages/platform/src/testing/reviewable-contract.ts",
  "packages/platform/src/testing/workflow-runnable-contract.ts",
  // bunfig.toml preload
  "packages/db/src/testing/pglite-release.ts",
  // tests/integration-jobs.test.ts asserts this exact path
  "packages/db/src/migrate.integration.test.ts",
  // entry points named by Dockerfile, compose, Helm, scripts and e2e commands
  "apps/control-host/src/main.ts",
  "apps/control-host/src/api/checkpoint-gc.ts",
  "apps/control-host/src/api/demo-accounts.ts",
  "apps/control-host/src/api/demo-data.ts",
  "apps/control-host/src/api/forget-lost-checkpoints.ts",
  "apps/control-host/src/api/keys.ts",
  "apps/control-host/src/api/route-error-coverage.ts",
  "apps/control-host/src/api/session-archive.ts",
  "apps/control-host/src/api/settings.ts",
  "apps/control-host/src/api/upgrade-check.ts",
];
