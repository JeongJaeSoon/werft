import {
  createPostgresAuditSlackTextSetting,
  createPostgresPersonalMcpReviewSetting,
  createPostgresWebSearchSetting,
  type Database,
} from "@werft-ai/db";
import type { ApiRouter } from "./app.ts";
import {
  registerWorkspaceRoutes,
  type WorkspaceRouteDeps,
} from "./routes/access-control/workspaces.ts";

/** Workspace routes with the personal-connection review, web search and audit text switches in Postgres. */
export function registerWorkspaceRoutesOn(
  db: Database,
  router: ApiRouter,
  deps: Omit<
    WorkspaceRouteDeps,
    "auditSlackText" | "personalMcpReview" | "webSearch"
  >,
): void {
  registerWorkspaceRoutes(router, {
    ...deps,
    auditSlackText: createPostgresAuditSlackTextSetting(db),
    personalMcpReview: createPostgresPersonalMcpReviewSetting(db),
    webSearch: createPostgresWebSearchSetting(db),
  });
}
