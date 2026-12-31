import {
  createPostgresExtensionBundleStore,
  type createPostgresGitHubAppStore,
  createPostgresSkillRepositoryStore,
  type Database,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createExtensionBundleService,
  createSkillRepositoryService,
} from "@werft-ai/platform";
import type { WorkspaceRulesOf } from "@werft-ai/system";
import { skillServiceOn } from "../api/extension-deps.ts";
import { repositorySkillGate } from "../api/gateway-wiring.ts";
import {
  checkBeyondRequest,
  listingBeyondRequest,
  skillCheckLogs,
} from "../api/routes/extensions/skills/skill-repositories.ts";
import {
  type wireGitHubAppDirectory,
  wireGitHubSkillReader,
} from "./github-api.ts";
import { startDailySkillCheck } from "./skill-daily-check.ts";
import { renderedHostExtractor } from "./skill-hosts.ts";

/** The skills uploaded and those of registered repositories. */
export function wireSkills(deps: {
  db: Database;
  authorization: AuthorizationPolicy;
  objects: Parameters<typeof skillServiceOn>[1]["objects"];
  appStore: Pick<
    ReturnType<typeof createPostgresGitHubAppStore>,
    "credentials"
  >;
  directory: ReturnType<typeof wireGitHubAppDirectory>;
  rulesOf: WorkspaceRulesOf;
  logger: StructuredLogger;
}) {
  const { db, authorization, objects, appStore, directory, logger } = deps;
  // One host reader for the repository gate and the review screen, so they agree.
  const skillHosts = renderedHostExtractor;
  const reader = wireGitHubSkillReader({ logger });
  // Repository versions and uploads share one gate and its concurrency limit.
  const gate = repositorySkillGate(db, deps.rulesOf);
  const bundles =
    objects === undefined
      ? undefined
      : createExtensionBundleService({
          store: createPostgresExtensionBundleStore(db),
          objects,
          hosts: skillHosts,
          gate,
        });
  // Registered repositories list their skills switched off; without the bucket
  // a skill could never be switched on, so the routes are absent with the rest.
  const listing = listingBeyondRequest(
    createPostgresSkillRepositoryStore(db),
    (workspaceId: string) => appStore.credentials("author", workspaceId),
  );
  const skillRepositories =
    bundles === undefined
      ? undefined
      : createSkillRepositoryService({
          authorization,
          store: listing.store,
          reader,
          apps: listing.apps,
          installations: (app) => directory.installations(app),
          installationFor: (app, repo) => directory.installationFor(app, repo),
          installation: (app, installationId) =>
            directory.installation(app, installationId),
          bundles: checkBeyondRequest(bundles),
          ...skillCheckLogs(logger),
        });
  startDailySkillCheck(skillRepositories, logger);
  const skills = skillServiceOn(db, {
    authorization,
    objects,
    hosts: skillHosts,
    gate,
    repositories: skillRepositories,
  });
  return { skills, skillRepositories, reader };
}
