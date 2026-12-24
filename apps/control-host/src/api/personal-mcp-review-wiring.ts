import {
  createPostgresAuditSlackTextSetting,
  createPostgresChannelReadingSetting,
  createPostgresPersonalMcpReviewSetting,
  createPostgresPublicWebReadSetting,
  createPostgresWebSearchSetting,
  createPostgresWorkspaceNameStore,
  type Database,
} from "@werft-ai/db";
import type { ApiRouter } from "./app.ts";
import {
  registerWorkspaceRoutes,
  type WorkspaceRouteDeps,
} from "./routes/access-control/workspaces.ts";

/** Workspace routes with the name and the personal-connection review, web search, public web read, channel reading and audit text settings in Postgres. */
export function registerWorkspaceRoutesOn(
  db: Database,
  router: ApiRouter,
  deps: Omit<
    WorkspaceRouteDeps,
    | "auditSlackText"
    | "channelReading"
    | "personalMcpReview"
    | "webSearch"
    | "publicWebRead"
    | "workspaceName"
  >,
): void {
  registerWorkspaceRoutes(router, {
    ...deps,
    auditSlackText: createPostgresAuditSlackTextSetting(db),
    channelReading: createPostgresChannelReadingSetting(db),
    personalMcpReview: createPostgresPersonalMcpReviewSetting(db),
    webSearch: createPostgresWebSearchSetting(db),
    publicWebRead: createPostgresPublicWebReadSetting(db),
    workspaceName: createPostgresWorkspaceNameStore(db),
  });
}
