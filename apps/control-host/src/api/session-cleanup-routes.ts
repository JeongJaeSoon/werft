import {
  createPostgresExecutionRevocationAdmin,
  createPostgresSessionCleanupAdmin,
  overdueSlackUninstallsOf,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createExecutionRevocationAdminService,
  createSessionCleanupAdminService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerExecutionRevocationRoutes } from "./routes/sessions/execution-revocations.ts";
import { registerSessionCleanupRoutes } from "./routes/sessions/session-cleanups.ts";
import { registerSlackOverduePurgeRoutes } from "./routes/surface/slack-overdue-purges.ts";

/**
 * The admin's routes that need only the database and the policy: the
 * unused-session cleanup's list and restore, the revocation of a session's
 * execution Grant, and the removed Slack installs overdue for deletion.
 */
export function sessionCleanupRoutes(deps: {
  db: Parameters<typeof createPostgresSessionCleanupAdmin>[0];
  authorization: AuthorizationPolicy;
}): (router: ApiRouter) => void {
  const service = createSessionCleanupAdminService({
    authorization: deps.authorization,
    store: createPostgresSessionCleanupAdmin(deps.db),
  });
  const revocations = createExecutionRevocationAdminService({
    authorization: deps.authorization,
    store: createPostgresExecutionRevocationAdmin(deps.db),
  });
  return (router) => {
    registerSessionCleanupRoutes(router, service);
    registerExecutionRevocationRoutes(router, revocations);
    registerSlackOverduePurgeRoutes(router, deps.authorization, (workspaceId) =>
      overdueSlackUninstallsOf(deps.db, workspaceId, new Date()),
    );
  };
}
