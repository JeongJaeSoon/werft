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
  /**
   * E2: error classes that extend Error itself, per product file from the
   * repository root. The egress proxy imports no package and the SDK and
   * client are published alone, so theirs stay here.
   */
  plainErrorClasses: Readonly<Record<string, number>>;
  /**
   * E3: `new ApiHttpError(<number>, …)` and `new WorkerGatewayError(<number>,
   * …)` per product file from the repository root.
   */
  numberedStatuses: Readonly<Record<string, number>>;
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
  /**
   * Product files over 1,500 lines, with the line count each may not pass. A
   * file not listed here may not pass 1,500 lines. A file that shrinks has
   * its count lowered here (or its entry deleted at 1,500 or fewer). Product
   * files are the `src` of every workspace package except tests, `*.gen.ts`,
   * `testing/` helpers, the testkit package, and `openapi.ts`, which grows
   * with every route it documents.
   */
  lineCap: Readonly<Record<string, number>>;
};

export const baseline: Baseline = {
  crossDomainImports: [
    // Files that sat directly under packages/db/src, which A2 does not read,
    // until they moved into the domain that owns them, and the domain files
    // that imported them there.
    "packages/db/src/access-control/action-notices.ts -> surface/link-posting.ts",
    "packages/db/src/access-control/agent-admins.ts -> agents/agents.ts",
    "packages/db/src/access-control/login-providers.ts -> sessions/installation-settings.ts",
    "packages/db/src/access-control/login-settings.ts -> sessions/installation-settings.ts",
    "packages/db/src/access-control/member-teams.ts -> limits/budget-accounts.ts",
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
    "packages/db/src/extensions/bundles/extension-bundles.ts -> agents/agents.ts",
    "packages/db/src/extensions/mcp/agent-workspace-mcp.ts -> agents/agents.ts",
    "packages/db/src/github/agent-github.ts -> agents/agents.ts",
    "packages/db/src/github/agent-github.ts -> sessions/postgres-unit-of-work.ts",
    "packages/db/src/github/catalog-repositories.ts -> sessions/installation-settings.ts",
    "packages/db/src/github/github-webhook-settings.ts -> sessions/installation-settings.ts",
    "packages/db/src/limits/exchange-budget.ts -> sessions/session-events.ts",
    "packages/db/src/sessions/control-unit-of-work.ts -> agents/rename-control.ts",
    "packages/db/src/sessions/cut-off-input.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/emergency-stop.ts -> action/push-intents.ts",
    "packages/db/src/sessions/installation-settings.ts -> secrets/secret-values.ts",
    "packages/db/src/sessions/pending-requests.ts -> action/push-requests.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/administers.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/agent-caller-limits.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/credential-bindings.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/env-variables.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> access-control/session-shares.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> agents/release-labels.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> checkpoints/checkpoint-runtime.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> extensions/mcp/agent-workspace-mcp.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> github/github-settings.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> limits/exchange-budget.ts",
    "packages/db/src/sessions/postgres-unit-of-work.ts -> limits/workspace-limit.ts",
    "packages/db/src/sessions/settings-document.ts -> github/catalog-repositories.ts",
    "packages/db/src/sessions/settings-document.ts -> secrets/secret-values.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/agent-caller-limits.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/env-variables.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> access-control/model-cut-notices.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> action/push-follow-ups.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> action/push-intents.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> checkpoints/checkpoint-runtime.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> limits/provider-exchanges.ts",
    "packages/db/src/sessions/worker-unit-of-work.ts -> scheduler/launch-quarantine.ts",
    "packages/db/src/surface/slack-outbox.ts -> agents/agents.ts",
    "packages/db/src/usage/metrics-reader.ts -> sessions/input-limits.ts",
    "packages/db/src/usage/usage-reader.ts -> sessions/input-limits.ts",
  ],
  kielToWacheImports: [
    // What the code held when L1 came in, after the db root move: each pair
    // is a Wache file a Kiel file loads, or one that declares a name it uses.
    "packages/db/src/action/pull-request-drain.ts -> packages/db/src/surface/schema.ts",
    "packages/db/src/action/pull-request-drain.ts -> packages/platform/src/surface/action-notice.ts",
    "packages/db/src/action/push-follow-ups.ts -> packages/db/src/conversations/index.ts",
    "packages/db/src/action/push-follow-ups.ts -> packages/db/src/conversations/turn-sources.ts",
    "packages/db/src/limits/budget-unknown.ts -> packages/db/src/conversations/schema.ts",
    "packages/db/src/limits/schema.ts -> packages/db/src/conversations/schema.ts",
    "packages/db/src/sessions/schema.ts -> packages/db/src/conversations/schema.ts",
    "packages/db/src/sessions/schema.ts -> packages/platform/src/conversations/source-sets.ts",
  ],
  contractsBehaviour: {},
  plainErrorClasses: {
    "apps/control-host/src/api/api-settings.ts": 1,
    "apps/control-host/src/api/catalog-config.ts": 1,
    "apps/control-host/src/api/github-api-config.ts": 1,
    "apps/control-host/src/api/github-link.ts": 2,
    "apps/control-host/src/api/oidc/errors.ts": 3,
    "apps/control-host/src/api/provider-login.ts": 1,
    "apps/control-host/src/api/slack-config.ts": 1,
    "apps/control-host/src/api/startup-wait.ts": 1,
    "apps/control-host/src/cli/budget-unknown.ts": 1,
    "apps/control-host/src/cli/conversation-records.ts": 1,
    "apps/control-host/src/cli/login-recovery.ts": 1,
    "apps/control-host/src/cli/private-channel-sessions.ts": 1,
    "apps/control-host/src/cli/settings.ts": 1,
    "apps/control-host/src/cli/slack-app.ts": 1,
    "apps/control-host/src/cli/slack-inbound-payloads.ts": 1,
    "apps/control-host/src/cli/slack-install.ts": 2,
    "apps/control-host/src/cli/slack-interaction-sign.ts": 1,
    "apps/control-host/src/cli/slack-notice.ts": 1,
    "apps/control-host/src/ingest/otlp-json.ts": 1,
    "apps/egress-proxy/src/credential.ts": 2,
    "apps/egress-proxy/src/request-bodies.ts": 3,
    "apps/worker/src/checkpoint-restore.ts": 1,
    "apps/worker/src/extension-bundles.ts": 1,
    "apps/worker/src/session-checkpoints.ts": 2,
    "apps/worker/src/workspace.ts": 3,
    "packages/adapters/chat/slack/src/slack-config-api.ts": 1,
    "packages/adapters/chat/slack/src/slack-inbox.ts": 2,
    "packages/adapters/chat/slack/src/slack-oidc.ts": 2,
    "packages/adapters/chat/slack/src/slack-session-handler.ts": 1,
    "packages/adapters/execution/kubernetes/src/backend.ts": 4,
    "packages/adapters/execution/local-docker/src/backend.ts": 8,
    "packages/adapters/execution/local-docker/src/workspace-migration.ts": 1,
    "packages/adapters/runtimes/claude/src/component-identity.ts": 1,
    "packages/adapters/runtimes/claude/src/plugin-skills.ts": 2,
    "packages/adapters/runtimes/claude/src/session-store.ts": 1,
    "packages/client/src/errors.ts": 1,
    "packages/db/src/access-control/agent-admins.ts": 2,
    "packages/db/src/access-control/identity.ts": 1,
    "packages/db/src/access-control/invites.ts": 1,
    "packages/db/src/app-role.ts": 1,
    "packages/db/src/control-shared.ts": 1,
    "packages/db/src/conversations/channel-summaries.ts": 1,
    "packages/db/src/conversations/conversation-call-store.ts": 3,
    "packages/db/src/github/agent-github.ts": 1,
    "packages/db/src/limits/budget-unknown.ts": 1,
    "packages/db/src/request-deadline.ts": 1,
    "packages/db/src/sessions/cleanup-sweep.ts": 1,
    "packages/db/src/sessions/database-server-addresses.ts": 1,
    "packages/db/src/sessions/settings-document.ts": 1,
    "packages/db/src/sessions/task-close.ts": 1,
    "packages/db/src/surface/conversation-records.ts": 1,
    "packages/db/src/surface/conversation-routes.ts": 1,
    "packages/db/src/surface/m1-judgments.ts": 2,
    "packages/db/src/surface/slack-outbox.ts": 2,
    "packages/platform/src/access-control/ports/identity-store.ts": 3,
    "packages/platform/src/action/change-request/pull-request-template.ts": 1,
    "packages/platform/src/action/ports/forge.ts": 1,
    "packages/platform/src/agents/release-ids.ts": 1,
    "packages/platform/src/catalog/credentials.ts": 1,
    "packages/platform/src/conversations/conversation-read-tools.ts": 1,
    "packages/platform/src/conversations/ports/conversation-call-store.ts": 2,
    "packages/platform/src/extensions/bundles/bundle-service.ts": 1,
    "packages/platform/src/extensions/mcp/remote.ts": 1,
    "packages/platform/src/github/ports/github-app-store.ts": 1,
    "packages/platform/src/github/ports/github-gate.ts": 4,
    "packages/platform/src/limits/installation-limits.ts": 2,
    "packages/platform/src/ports/outbound-http.ts": 1,
    "packages/platform/src/scheduler/execution-backend-common.ts": 2,
    "packages/platform/src/scheduler/ports/execution-backend.ts": 3,
    "packages/platform/src/secrets/secret-cipher.ts": 2,
    "packages/platform/src/sessions/achievements/achievement-judge.ts": 1,
    "packages/platform/src/sessions/achievements/decisions-client.ts": 1,
    "packages/platform/src/sessions/model-discovery.ts": 1,
    "packages/platform/src/sessions/ports/session-unit-of-work.ts": 1,
    "packages/platform/src/sessions/settings-document.ts": 1,
    "packages/runtime-core/src/checkpoint-manifest.ts": 1,
    "packages/runtime-core/src/extension-bundle-archive.ts": 1,
    "packages/runtime-core/src/module.ts": 2,
    "packages/runtime-core/src/transcript-store.ts": 1,
    "packages/runtime-core/src/worker-gateway-client.ts": 1,
    "packages/sdk/src/core/errors.ts": 1,
    "packages/storage/src/s3.ts": 3,
    "packages/storage/src/scoped-objects.ts": 1,
  },
  numberedStatuses: {
    "apps/control-host/src/api/app.ts": 6,
    "apps/control-host/src/api/egress/exchanges.ts": 3,
    "apps/control-host/src/api/egress/object-store.ts": 2,
    "apps/control-host/src/api/egress/provider.ts": 1,
    "apps/control-host/src/api/routes/access-control/auth.ts": 42,
    "apps/control-host/src/api/routes/access-control/invites.ts": 7,
    "apps/control-host/src/api/routes/access-control/linked-accounts.ts": 9,
    "apps/control-host/src/api/routes/access-control/login-sessions.ts": 2,
    "apps/control-host/src/api/routes/access-control/view-marks.ts": 1,
    "apps/control-host/src/api/routes/access-control/workspaces.ts": 9,
    "apps/control-host/src/api/routes/agents/agents.ts": 1,
    "apps/control-host/src/api/routes/errors.ts": 4,
    "apps/control-host/src/api/routes/extensions/skills/skills.ts": 1,
    "apps/control-host/src/api/routes/github/github-webhook.ts": 2,
    "apps/control-host/src/api/routes/sessions/events.ts": 3,
    "apps/control-host/src/api/routes/sessions/sessions.ts": 1,
    "apps/control-host/src/api/routes/sessions/timeline.ts": 1,
    "apps/control-host/src/api/routes/surface/slack-apps.ts": 1,
    "apps/control-host/src/api/routes/surface/slack-events.ts": 3,
    "apps/control-host/src/api/routes/surface/slack-interactions.ts": 3,
    "apps/control-host/src/api/routes/surface/slack-judgments.ts": 1,
    "apps/control-host/src/api/routes/workers/conversation-runtime.ts": 12,
    "apps/control-host/src/api/routes/workers/worker.ts": 1,
    "packages/platform/src/workers/egress-refusals.ts": 5,
    "packages/platform/src/workers/provider-exchanges.ts": 2,
    "packages/platform/src/workers/worker-gateway-heartbeat.ts": 3,
    "packages/platform/src/workers/worker-gateway.ts": 77,
  },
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
    // Migration tooling under src that only packages/db/scripts and tests
    // load. drizzle-kit is a devDependency; as a dependency every image that
    // installs db would carry it.
    "packages/db/src/migration-folder.ts -> drizzle-kit/api",
    "packages/db/src/schema-drift.ts -> drizzle-kit/api",
    // The `bun test` preload, a test-only file whose path is fixed (below).
    "packages/db/src/testing/pglite-release.ts -> @electric-sql/pglite",
  ],
  lineCap: {
    "apps/control-host/src/api/server.ts": 2647,
    "apps/egress-proxy/src/credential.ts": 4275,
    "apps/web/src/routes/achievement-rules.tsx": 1785,
    "apps/web/src/routes/settings-skill-repository.tsx": 2557,
    "apps/worker/src/session-checkpoints.ts": 2052,
    "apps/worker/src/worker-host.ts": 5471,
    "apps/worker/src/workspace.ts": 1520,
    "packages/adapters/chat/slack/src/slack-prompts.ts": 1547,
    "packages/adapters/chat/slack/src/slack-session-handler.ts": 3209,
    "packages/adapters/execution/local-docker/src/backend.ts": 2022,
    "packages/adapters/forge/github/src/forge-github.ts": 2048,
    "packages/contracts/src/worker-protocol/index.ts": 1963,
    "packages/db/src/access-control/identity.ts": 1640,
    "packages/db/src/access-control/surface-bindings.ts": 1734,
    "packages/db/src/extensions/bundles/extension-bundles.ts": 1589,
    "packages/db/src/extensions/skills/skill-repositories.ts": 1839,
    "packages/db/src/sessions/postgres-unit-of-work.ts": 2604,
    "packages/db/src/sessions/worker-unit-of-work.ts": 4299,
    "packages/db/src/surface/slack-outbox.ts": 2854,
    "packages/platform/src/action/change-request/pull-request-service.ts": 1584,
    "packages/platform/src/checkpoints/checkpoint-service.ts": 2377,
    "packages/platform/src/sessions/session-service.ts": 1893,
    "packages/platform/src/workers/worker-gateway.ts": 3973,
  },
};

/**
 * The product files left directly under packages/db/src, which A2 does not
 * read: the package entry, the schema drizzle-kit reads, the path-fixed
 * exports and what they load, the migration tooling, and helpers every domain
 * uses. Any other file goes into the domain that owns it. Paths are from the
 * repository root.
 */
export const dbRootFiles: readonly string[] = [
  "packages/db/src/app-role.ts",
  "packages/db/src/commit-notices.ts",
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
  "packages/db/src/schema-shared.ts",
  "packages/db/src/schema.ts",
  "packages/db/src/slack-wake.ts",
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
  "packages/contracts/src/access-control/queue-keys.ts",
  "packages/contracts/src/api/execution-queue.ts",
  "packages/contracts/src/github/github-rules.ts",
  "packages/contracts/src/shared/agent-card.ts",
  "packages/contracts/src/shared/error-definitions.ts",
  "packages/contracts/src/shared/execution.ts",
  "packages/contracts/src/shared/settings.ts",
  "packages/db/src/migrate.ts",
  "packages/db/src/pool.ts",
  "packages/db/src/sessions/scheduler-wake.ts",
  "packages/db/src/slack-wake.ts",
  "packages/db/src/testing/checkpoints.ts",
  "packages/db/src/testing/decision-model.ts",
  "packages/db/src/testing/empty-admin-team.ts",
  "packages/db/src/testing/fixture-agent.ts",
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
  "packages/platform/src/testing/skill-gate.ts",
  "packages/platform/src/testing/workflow-runnable-contract.ts",
  // bunfig.toml preload
  "packages/db/src/testing/pglite-release.ts",
  // tests/integration-jobs.test.ts asserts this exact path
  "packages/db/src/migrate.integration.test.ts",
  // entry points named by Dockerfile, compose, Helm, scripts and e2e commands
  "apps/control-host/src/main.ts",
  "apps/control-host/src/api/route-error-coverage.ts",
  "apps/control-host/src/cli/checkpoint-gc.ts",
  "apps/control-host/src/cli/demo-accounts.ts",
  "apps/control-host/src/cli/demo-data.ts",
  "apps/control-host/src/cli/forget-lost-checkpoints.ts",
  "apps/control-host/src/cli/grants.ts",
  "apps/control-host/src/cli/keys.ts",
  "apps/control-host/src/cli/session-archive.ts",
  "apps/control-host/src/cli/settings.ts",
  "apps/control-host/src/cli/slack-app.ts",
  "apps/control-host/src/cli/slack-install.ts",
  "apps/control-host/src/cli/upgrade-check.ts",
  // a command's path before it moved to cli/, which docs and charts of
  // earlier releases still run; kept until the next release
  "apps/control-host/src/api/budget-unknown.ts",
  "apps/control-host/src/api/checkpoint-gc.ts",
  "apps/control-host/src/api/conversation-records.ts",
  "apps/control-host/src/api/conversation-turn.ts",
  "apps/control-host/src/api/forget-lost-checkpoints.ts",
  "apps/control-host/src/api/grants.ts",
  "apps/control-host/src/api/keys.ts",
  "apps/control-host/src/api/login-recovery.ts",
  "apps/control-host/src/api/private-channel-sessions.ts",
  "apps/control-host/src/api/session-archive.ts",
  "apps/control-host/src/api/settings.ts",
  "apps/control-host/src/api/slack-app.ts",
  "apps/control-host/src/api/slack-inbound-payloads.ts",
  "apps/control-host/src/api/slack-install.ts",
  "apps/control-host/src/api/slack-notice.ts",
  "apps/control-host/src/api/upgrade-check.ts",
];
