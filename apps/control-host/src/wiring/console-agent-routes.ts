import { type Database, repositoryDockerNoticesFor } from "@werft-ai/db";
import type { ApiRouter } from "../api/app.ts";
import { registerAgentRoutes } from "../api/routes/agents/agents.ts";
import { registerRepositoryDockerNoticeRoutes } from "../api/routes/agents/repository-docker-notices.ts";

/** The console's agent routes, with the lines its inbox shows about them. */
export function registerConsoleAgentRoutes(
  router: ApiRouter,
  agents: Parameters<typeof registerAgentRoutes>[1],
  db: Database,
) {
  registerAgentRoutes(router, agents);
  registerRepositoryDockerNoticeRoutes(router, (workspaceId, userId) =>
    repositoryDockerNoticesFor(db, workspaceId, userId),
  );
}
