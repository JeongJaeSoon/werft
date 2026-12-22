/**
 * Type errors per file in tests/ that predate their typecheck. The counts only
 * shrink: scripts/typecheck-test-imports.ts fails on a file with more errors
 * than here, and on a file with fewer until its entry comes down
 * (`bun scripts/typecheck-test-imports.ts --update` rewrites this file).
 * .github/scripts/baseline-ratchet.ts fails a PR whose total grew unless it
 * carries the `baseline-grows` label.
 */
export const testTypeErrors: Readonly<Record<string, number>> = {
  "tests/architecture.test.ts": 1,
  "tests/catalog-mismatch.integration.test.ts": 2,
  "tests/checkpoint-flow.test.ts": 3,
  "tests/checkpoint-pins.test.ts": 7,
  "tests/ci-concurrency.test.ts": 4,
  "tests/ci-static-checks.pre-pr.test.ts": 1,
  "tests/ci-static-checks.test.ts": 11,
  "tests/context-gap-flow.integration.test.ts": 1,
  "tests/conversation-runtime-flow.test.ts": 2,
  "tests/credential-routes.test.ts": 4,
  "tests/drain-park-flow.integration.test.ts": 2,
  "tests/egress-denial-memory.test.ts": 3,
  "tests/feature-gate-flow.integration.test.ts": 2,
  "tests/fetch-pinned.test.ts": 1,
  "tests/images.test.ts": 10,
  "tests/interrupt-flow.integration.test.ts": 2,
  "tests/lease-clock.integration.test.ts": 1,
  "tests/log-shape.test.ts": 1,
  "tests/object-store-route.test.ts": 1,
  "tests/park-resume-flow.integration.test.ts": 4,
  "tests/release-auto.test.ts": 4,
  "tests/scheduler-launch-claim.integration.test.ts": 2,
  "tests/seat-load.keepalive.test.ts": 1,
  "tests/seat-load.test.ts": 1,
  "tests/session-fork-restore.test.ts": 2,
  "tests/stack-cleanup.test.ts": 1,
  "tests/test-ops-bundle.test.ts": 1,
  "tests/test-ops.test.ts": 3,
  "tests/tool-call-audit.integration.test.ts": 4,
  "tests/turn-trace-context.integration.test.ts": 1,
  "tests/unit-part.test.ts": 4,
  "tests/verify-browser-path.test.ts": 1,
  "tests/verify-design-compare-cleanup.test.ts": 1,
  "tests/verify-design-compare.test.ts": 7,
  "tests/verify-design-values.test.ts": 20,
  "tests/verify-stack.test.ts": 1,
  "tests/verify-werft-response-capture.test.ts": 1,
  "tests/worker-checkpoint-publish.test.ts": 3,
  "tests/worker-protocol-compat.test.ts": 4,
};
