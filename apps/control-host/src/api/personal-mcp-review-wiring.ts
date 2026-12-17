import {
  createPostgresPersonalMcpReviewSetting,
  type Database,
} from "@werft-ai/db";
import type { ApiRouter } from "./app.ts";
import {
  registerWorkspaceRoutes,
  type WorkspaceRouteDeps,
} from "./routes/access-control/workspaces.ts";

/** Workspace routes with the personal-connection review switch in Postgres. */
export function registerWorkspaceRoutesOn(
  db: Database,
  router: ApiRouter,
  deps: Omit<WorkspaceRouteDeps, "personalMcpReview">,
): void {
  registerWorkspaceRoutes(router, {
    ...deps,
    personalMcpReview: createPostgresPersonalMcpReviewSetting(db),
  });
}
