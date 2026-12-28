import {
  createPostgresMaskingRepositoryStore,
  createPostgresMaskingRuleStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createMaskingRepositoryCheck,
  createMaskingRuleService,
  type GitHubAppDirectory,
  type GitHubAppStore,
  MASKING_DAILY_PASS_MS,
  type MaskingRepositoryReader,
  type MaskingRuleReader,
} from "@werft-ai/platform";

/**
 * The filter this server has cannot read a rule file. It says so, so that no
 * rule is saved and no file is taken as one without errors.
 */
export const maskingRuleReader: MaskingRuleReader = {
  read: () =>
    Promise.reject(new Error("This server's filter reads no rule file")),
};

/** The workspace's masking rules: the screen's, and the company repository's. */
export function wireMaskingRules(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  apps: Pick<GitHubAppStore, "credentials">;
  directory: Pick<
    GitHubAppDirectory,
    "describe" | "installation" | "installationFor"
  >;
  github: MaskingRepositoryReader;
  logger: Pick<StructuredLogger, "warn">;
}) {
  const { directory, logger } = deps;
  // No error message: the filter's can quote a rule of the file.
  const failed = (error: unknown, fields: Record<string, unknown> = {}) =>
    logger.warn("A masking rule file check failed", {
      ...fields,
      error_name: error instanceof Error ? error.name : typeof error,
    });
  const check = createMaskingRepositoryCheck({
    store: createPostgresMaskingRepositoryStore(deps.db),
    github: deps.github,
    rules: maskingRuleReader,
    apps: (workspaceId) => deps.apps.credentials("author", workspaceId),
    ownerOf: async (app) => (await directory.describe(app)).owner ?? null,
    installationFor: (app, repo) => directory.installationFor(app, repo),
    installation: (app, id) => directory.installation(app, id),
    failed,
  });
  setInterval(
    () => void check.daily().catch(failed),
    MASKING_DAILY_PASS_MS,
  ).unref();
  return {
    service: createMaskingRuleService({
      authorization: deps.authorization,
      store: createPostgresMaskingRuleStore(deps.db),
      reader: maskingRuleReader,
    }),
    /** Not awaited: GitHub's delivery is answered before the file is read. */
    pushed: (push: Parameters<typeof check.pushed>[0]) =>
      void check.pushed(push).catch(failed),
  };
}
