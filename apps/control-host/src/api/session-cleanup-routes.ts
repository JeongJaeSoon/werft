import {
  createPostgresExecutionRevocationAdmin,
  createPostgresSessionCleanup,
  overdueSlackUninstallsOf,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createExecutionRevocationAdminService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerExecutionRevocationRoutes } from "./routes/sessions/execution-revocations.ts";
import { registerUnusedSessionRoutes } from "./routes/sessions/unused-sessions.ts";
import { registerSlackOverduePurgeRoutes } from "./routes/surface/slack-overdue-purges.ts";

/**
 * The owner's routes that need only the database and the policy: the count
 * of unused sessions, the revocation of a session's
 * execution Grant, and the removed Slack installs overdue for deletion.
 */
export function sessionCleanupRoutes(deps: {
  db: Parameters<typeof createPostgresSessionCleanup>[0];
  authorization: AuthorizationPolicy;
}): (router: ApiRouter) => void {
  const cleanup = createPostgresSessionCleanup(deps.db);
  const revocations = createExecutionRevocationAdminService({
    authorization: deps.authorization,
    store: createPostgresExecutionRevocationAdmin(deps.db),
  });
  return (router) => {
    registerUnusedSessionRoutes(router, deps.authorization, cleanup);
    registerExecutionRevocationRoutes(router, revocations);
    registerSlackOverduePurgeRoutes(router, deps.authorization, (workspaceId) =>
      overdueSlackUninstallsOf(deps.db, workspaceId, new Date()),
    );
  };
}
