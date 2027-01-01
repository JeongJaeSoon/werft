import { createPostgresPushLooks as createPushLooksWith } from "../action/push-looks.ts";
import { createPostgresPushTargets as createPushTargetsWith } from "../action/push-targets.ts";
import { createPostgresGitHubGateStore as createGitHubGateStoreWith } from "../github/github-settings.ts";
import type { Database } from "../queries.ts";
import {
  emergencyStopHolds,
  sessionHeld,
} from "../surface/emergency-stop-hold.ts";
import { tellPullRequestFound } from "../surface/pull-request-found.ts";

export * from "../action/pull-requests.ts";
export * from "../action/session-pushes.ts";
export * from "../commit-notices.ts";
export * from "../github/agent-github.ts";
export * from "../github/agent-pushed-branches.ts";
export * from "../github/catalog-repositories.ts";
export * from "../github/github-app-manifest-states.ts";
export * from "../github/github-apps.ts";
export * from "../github/github-installations.ts";
export * from "../github/github-oauth.ts";
export * from "../github/github-packages.ts";
export * from "../github/github-pins.ts";
export * from "../github/github-settings.ts";
export * from "../github/github-webhook-deliveries.ts";
export * from "../github/github-webhook-settings.ts";
export * from "../github/mcp-egress.ts";
export * from "../github/session-identity.ts";
export {
  githubCeilingSection,
  githubPackagesSection,
  repositoriesSection,
} from "../github/setting-section.ts";
export * from "../sessions/commit-attributions.ts";
export * from "../sessions/repository-attachments.ts";
export {
  attachedRepositoryEnvironment,
  claimRepositoryEnvironment,
  createPostgresRepositoryCommandStore,
  repositoryTurnInstructions,
} from "../sessions/repository-commands.ts";
export {
  claimConfigRead,
  pendingConfigReads,
  sessionConfigKeys,
  sessionRepositoryInputs,
} from "../sessions/repository-inputs.ts";
export * from "../sessions/session-attribution.ts";
export * from "../surface/package-stores.ts";
export * from "../surface/repository-docker-notices.ts";

export const createPostgresPushTargets = (db: Database) =>
  createPushTargetsWith(db, sessionHeld);

export const createPostgresPushLooks = (db: Database) =>
  createPushLooksWith(db, tellPullRequestFound);

export const createPostgresGitHubGateStore = (db: Database) =>
  createGitHubGateStoreWith(db, sessionHeld, emergencyStopHolds);
