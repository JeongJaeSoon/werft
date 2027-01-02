import {
  createPostgresCommitAttributionLedger,
  createPostgresGitHubMcpStore,
  createPostgresRepositoryAttachments,
  createPostgresRepositoryPins,
  createPostgresSessionAttributionStore,
  createPostgresSessionOutcomes,
  createPostgresTaskCloses,
} from "@werft-ai/db";
import { createPostgresEnvironmentScreenStore } from "@werft-ai/db/environments";
import {
  CONFIG_FILE,
  createInstructionsHeadService,
  createOutcomeRefresher,
  createSessionAttributionService,
  createSessionOutcomeService,
  createSessionPushList,
} from "@werft-ai/platform";
import { wireRepositoryAttachments } from "../../wiring/attachment-configuration.ts";
import { startEnvironmentUpkeep } from "../../wiring/environments.ts";
import { wireGitHubMcp } from "../../wiring/github-api.ts";
import { wireGitHubWebhook } from "../../wiring/github-webhook.ts";
import { wireGitHubWork } from "../../wiring/github-work.ts";
import { startLookAroundMarks } from "../../wiring/look-around-watch.ts";
import { wirePushes, wireWrittenTextCheck } from "../../wiring/pushes.ts";
import { wireBranchHeads } from "../../wiring/release-instructions.ts";
import { startConfigReads } from "../../wiring/werft-config-pass.ts";
import type { ApiRouter } from "../app.ts";
import { githubMcpGrantKeyOf } from "../egress/egress-authorizer.ts";
import { registerPullRequestRoutes } from "../routes/action/pull-requests.ts";
import { registerGitHubWebhookRoutes } from "../routes/github/github-webhook.ts";
import {
  registerGitHubWorkRoutes,
  registerSessionAttributionRoutes,
  registerSessionOutcomeRoutes,
} from "../routes/github/github-work.ts";
import { registerSlackInstructionsHeadRoutes } from "../routes/surface/slack-instructions-head.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { Extensions } from "./extensions.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Handoffs } from "./handoffs.ts";
import type { Installation } from "./installation.ts";
import type { Judgments } from "./judgments.ts";

export type GitHubWork = ReturnType<typeof wireGitHubWorkParts>;

export function wireGitHubWorkParts(
  parts: Environment & Databases & Catalog & Access & GitHubApp & Installation,
) {
  const {
    authorization,
    agentStore,
    catalog,
    github,
    logger,
    db,
    installed,
    consoleOrigin,
    githubGateStore,
    tools,
    secretKey,
    githubResolver,
    checkpointGitMemoryBytes,
    internalRouteOrigin,
    githubConnections,
    egressAuthorizer,
    checkpointStorage,
  } = parts;
  const slackInstructionsHead = createInstructionsHeadService({
    authorization,
    agents: agentStore,
    heads: wireBranchHeads({ catalog, gate: () => github, logger }),
  });
  const repositoryConfigDeps = { db, catalog, gate: github, logger, installed };
  startConfigReads(repositoryConfigDeps);
  const environmentUpkeep = startEnvironmentUpkeep({
    db,
    logger,
    gate: github,
    storage: checkpointStorage,
  });
  const checkText = wireWrittenTextCheck(logger);
  startLookAroundMarks({ db, github, logger });
  const sessionAttribution = createPostgresSessionAttributionStore(db);
  const writer = { attribution: sessionAttribution, catalog, consoleOrigin };
  const { githubWorkFor, pullRequestsFor } = wireGitHubWork(db, writer, {
    gate: github,
    store: githubGateStore,
    checkText,
    logger,
  });
  const githubWork = githubWorkFor(authorization);
  const commitAttributions = createPostgresCommitAttributionLedger(db);
  const pullRequests = pullRequestsFor(authorization);
  // The built-in `github` MCP server: session API services per grant's session.
  const githubMcpStore = createPostgresGitHubMcpStore(db);
  const repositoryAttachmentStore = createPostgresRepositoryAttachments(db);
  const repositoryPinStore = createPostgresRepositoryPins(db);
  const repositoryAttachments = wireRepositoryAttachments(
    repositoryConfigDeps,
    {
      store: repositoryAttachmentStore,
      pins: repositoryPinStore,
      context: githubGateStore,
    },
  );
  const githubMcp = wireGitHubMcp({
    db,
    logger,
    gate: github,
    agents: agentStore,
    checkText,
    receipts: githubGateStore,
    store: githubMcpStore,
    tools,
    authorization,
    consoleOrigin,
    services: (bound) => ({
      pullRequests: pullRequestsFor(bound),
      githubWork: githubWorkFor(bound),
      attachments: repositoryAttachments,
    }),
  });
  const pushes = wirePushes({
    db,
    logger,
    secretKey,
    catalog,
    gate: github,
    installations: githubResolver,
    sessions: githubMcpStore,
    tools,
    git: {
      maxGitMemoryBytes: checkpointGitMemoryBytes,
      internalOrigins:
        internalRouteOrigin === null ? [] : [internalRouteOrigin],
    },
  });
  // Each replica reads the state of the pull requests sessions opened; the
  // rate-limit budget is shared through the database.
  const sessionOutcomes = createPostgresSessionOutcomes(db);
  const environments = createPostgresEnvironmentScreenStore(db);
  const outcomeRefresher = createOutcomeRefresher({
    store: sessionOutcomes,
    tasks: createPostgresTaskCloses(db),
    askedFile: async (of) =>
      (await environments.asked(of)) ? CONFIG_FILE : null,
    gate: github,
    catalog,
    connections: githubConnections,
    resolver: githubResolver,
    logger,
  }).start();
  const githubMcpGrantKey =
    egressAuthorizer === null ? null : githubMcpGrantKeyOf(secretKey);
  return {
    environmentUpkeep,
    slackInstructionsHead,
    checkText,
    sessionAttribution,
    writer,
    githubWork,
    commitAttributions,
    pullRequests,
    githubMcpStore,
    repositoryAttachmentStore,
    repositoryPinStore,
    githubMcp,
    pushes,
    sessionOutcomes,
    outcomeRefresher,
    githubMcpGrantKey,
  };
}

export function publicGithubWorkRoutes(
  router: ApiRouter,
  parts: Environment &
    GitHubApp &
    Extensions &
    GitHubWork &
    Handoffs &
    Judgments,
) {
  const {
    githubAppStore,
    registeredGitHub,
    skillRepositories,
    environmentUpkeep,
    dueReads,
    mentions,
    githubWebhookDeliveries,
    logger,
  } = parts;
  registerGitHubWebhookRoutes(router, {
    deliveries: wireGitHubWebhook({
      webhookSecrets: (appId) => githubAppStore.webhookSecrets(appId),
      installationChanged: registeredGitHub.installationChanged,
      skillRepositories,
      environments: environmentUpkeep,
      pullRequestSignalled: dueReads.signalled,
      wordsWritten: mentions.wordsWritten,
      log: githubWebhookDeliveries,
      logger,
    }),
    logger,
  });
}

export function githubWorkRoutes(
  router: ApiRouter,
  parts: Catalog & Access & GitHubWork,
) {
  const {
    pullRequests,
    authorization,
    catalog,
    pushes,
    githubWork,
    sessionAttribution,
    sessionOutcomes,
    slackInstructionsHead,
  } = parts;
  registerPullRequestRoutes(
    router,
    pullRequests,
    createSessionPushList({ authorization, catalog, ...pushes }),
  );
  registerGitHubWorkRoutes(router, githubWork);
  registerSessionAttributionRoutes(
    router,
    createSessionAttributionService({
      authorization,
      store: sessionAttribution,
    }),
  );
  registerSessionOutcomeRoutes(
    router,
    createSessionOutcomeService({ authorization, store: sessionOutcomes }),
  );
  registerSlackInstructionsHeadRoutes(router, slackInstructionsHead);
}
