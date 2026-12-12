import { createPostgresSessionCleanupAdmin } from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createSessionCleanupAdminService,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { registerSessionCleanupRoutes } from "./routes/sessions/session-cleanups.ts";

/** The admin's list of the unused-session cleanup and the restore of a session it hid. */
export function sessionCleanupRoutes(deps: {
  db: Parameters<typeof createPostgresSessionCleanupAdmin>[0];
  authorization: AuthorizationPolicy;
}): (router: ApiRouter) => void {
  const service = createSessionCleanupAdminService({
    authorization: deps.authorization,
    store: createPostgresSessionCleanupAdmin(deps.db),
  });
  return (router) => registerSessionCleanupRoutes(router, service);
}
