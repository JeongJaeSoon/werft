import {
  createDatabaseAgentAuthority,
  createPostgresAgentCallerLimitsStore,
  createPostgresAgentHistory,
  createPostgresAgentIdentityStore,
  createPostgresAgentUsageStore,
  createPostgresSessionFleet,
} from "@werft-ai/db";
import {
  createAgentCallerLimitsService,
  createAgentHistoryService,
  createAgentIdentityService,
  createAgentService,
  createAgentUsageService,
} from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { wireReleaseInstructions } from "../../wiring/release-instructions.ts";
import type { ApiRouter } from "../app.ts";
import { installedAgentDeps } from "../catalog-config.ts";
import { extensionDepsFor } from "../extension-deps.ts";
import { registerAgentCallerLimitsRoutes } from "../routes/access-control/agent-caller-limits.ts";
import { registerAgentIdentityRoutes } from "../routes/access-control/agent-identities.ts";
import { registerAgentUsageRoutes } from "../routes/access-control/agent-usage.ts";
import { registerAgentHistoryRoutes } from "../routes/agents/agent-history.ts";
import { registerAgentRoutes } from "../routes/agents/agents.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";

export type Agents = ReturnType<typeof wireAgents>;

export function wireAgents(
  parts: Environment & Databases & Catalog & Access & GitHubApp,
) {
  const {
    db,
    authorization,
    agentStore,
    catalog,
    githubSettingsStore,
    slackWelcome,
    github,
    logger,
  } = parts;
  const extensionDeps = extensionDepsFor(db);
  const agents = createAgentService({
    authorization,
    store: agentStore,
    catalog,
    githubSettings: githubSettingsStore,
    welcome: slackWelcome,
    ...installedAgentDeps(process.env),
    releaseInstructions: wireReleaseInstructions({
      catalog,
      gate: () => github,
      descriptors: installedDescriptors,
      logger,
    }),
    extensions: extensionDeps,
    relationTo: createDatabaseAgentAuthority(db).relationTo,
    fleet: createPostgresSessionFleet(db),
  });
  const slackIdentityStore = createPostgresAgentIdentityStore(db);
  const agentIdentities = createAgentIdentityService({
    authorization,
    store: slackIdentityStore,
  });
  const agentUsage = createAgentUsageService({
    authorization,
    store: createPostgresAgentUsageStore(db),
  });
  const agentCallerLimits = createAgentCallerLimitsService({
    authorization,
    store: createPostgresAgentCallerLimitsStore(db),
  });
  const agentHistory = createAgentHistoryService({
    authorization,
    store: createPostgresAgentHistory(db),
  });
  return {
    extensionDeps,
    agents,
    agentHistory,
    slackIdentityStore,
    agentIdentities,
    agentUsage,
    agentCallerLimits,
  };
}

export function agentsRoutes(router: ApiRouter, parts: Environment & Agents) {
  const { agents, agentIdentities, logger, agentUsage, agentCallerLimits } =
    parts;
  registerAgentRoutes(router, agents);
  registerAgentHistoryRoutes(router, parts.agentHistory);
  registerAgentIdentityRoutes(router, { service: agentIdentities, logger });
  registerAgentUsageRoutes(router, agentUsage);
  registerAgentCallerLimitsRoutes(router, agentCallerLimits);
}
