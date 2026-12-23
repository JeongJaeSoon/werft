// Imports nothing: deploy/helm/render-check.ts reads it, in a job that
// installs no package.

/** The longest a stopping proxy waits for the calls under way. */
export const DEFAULT_DRAIN_CAP_MS = 120_000;
