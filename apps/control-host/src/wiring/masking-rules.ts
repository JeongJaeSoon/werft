import { type Database, eventsBefore } from "@werft-ai/db";
import {
  createPostgresMaskingPreviewTexts,
  createPostgresMaskingRepositoryStore,
  createPostgresMaskingRuleStore,
} from "@werft-ai/db/masking";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  type CompanyFileCheck,
  type CompanyMasking,
  createCompanyFileCheck,
  createCompanyMasking,
  createMaskingRepositoryCheck,
  createMaskingRulePreview,
  createMaskingRuleService,
  type createWorkerGateway,
  type GitHubAppDirectory,
  type GitHubAppStore,
  MASKING_DAILY_PASS_MS,
  type MaskingRepositoryReader,
  type MaskingRuleFinder,
  type MaskingRuleReader,
  viewerFor,
} from "@werft-ai/platform";
import { pdfText } from "./pdf-text.ts";

/**
 * The filter this server has cannot read a rule file. It says so, so that no
 * rule is saved and no file is taken as one without errors.
 */
const noReader = () =>
  Promise.reject(new Error("This server's filter reads no rule file"));
export const maskingRuleReader: MaskingRuleReader & MaskingRuleFinder = {
  read: noReader,
  find: noReader,
};

type WiredMasking = CompanyMasking & {
  /** Of a file an agent made, before anybody downloads it. */
  checkFile: CompanyFileCheck;
  /** For what workers send. */
  ofWorkers: NonNullable<
    Parameters<typeof createWorkerGateway>[0]["companyRules"]
  >;
};
const maskingOf = new WeakMap<Database, WiredMasking>();

/**
 * The rules in use, for the places that check a text by them: one for all that
 * ask over the same database, as it keeps the rule files it read.
 */
export function wireCompanyMasking(db: Database): WiredMasking {
  let masking = maskingOf.get(db);
  if (masking === undefined) {
    const company = createCompanyMasking({
      store: createPostgresMaskingRuleStore(db),
      finder: maskingRuleReader,
    });
    const { rulesOf } = company;
    masking = {
      ...company,
      checkFile: createCompanyFileCheck({ rulesOf, pdfText }),
      ofWorkers: {
        rulesOf,
        eventsBefore: (fence, sequence) => eventsBefore(db, fence, sequence),
      },
    };
    maskingOf.set(db, masking);
  }
  return masking;
}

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
  const { authorization } = deps;
  return {
    service: {
      ...createMaskingRuleService({
        authorization,
        store: createPostgresMaskingRuleStore(deps.db),
        reader: maskingRuleReader,
        repositorySeen: check.check,
      }),
      preview: createMaskingRulePreview({
        authorization,
        reader: maskingRuleReader,
        texts: createPostgresMaskingPreviewTexts(deps.db),
        viewerOf: async (caller) =>
          (await viewerFor(authorization, caller)).viewer,
      }),
    },
    /** Not awaited: GitHub's delivery is answered before the file is read. */
    pushed: (push: Parameters<typeof check.pushed>[0]) =>
      void check.pushed(push).catch(failed),
  };
}
