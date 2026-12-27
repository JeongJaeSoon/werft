import {
  createPostgresAuditSlackTextSetting,
  createPostgresChannelReadingSetting,
  createPostgresNewAgentPackagesSetting,
  createPostgresPersonalMcpReviewSetting,
  createPostgresPublicWebReadSetting,
  createPostgresSharedChannelsSetting,
  createPostgresWebSearchSetting,
  createPostgresWorkspaceNameStore,
  type Database,
} from "@werft-ai/db";
import type { ApiRouter } from "./app.ts";
import {
  registerWorkspaceRoutes,
  type WorkspaceRouteDeps,
} from "./routes/access-control/workspaces.ts";

/** Workspace routes with the name and the personal-connection review, web search, public web read, new agents' packages, channel reading, shared channels and audit text settings in Postgres. */
export function registerWorkspaceRoutesOn(
  db: Database,
  router: ApiRouter,
  deps: Omit<
    WorkspaceRouteDeps,
    | "auditSlackText"
    | "channelReading"
    | "newAgentPackages"
    | "personalMcpReview"
    | "sharedChannels"
    | "webSearch"
    | "publicWebRead"
    | "workspaceName"
  >,
): void {
  registerWorkspaceRoutes(router, {
    ...deps,
    auditSlackText: createPostgresAuditSlackTextSetting(db),
    channelReading: createPostgresChannelReadingSetting(db),
    sharedChannels: createPostgresSharedChannelsSetting(db),
    newAgentPackages: createPostgresNewAgentPackagesSetting(db),
    personalMcpReview: createPostgresPersonalMcpReviewSetting(db),
    webSearch: createPostgresWebSearchSetting(db),
    publicWebRead: createPostgresPublicWebReadSetting(db),
    workspaceName: createPostgresWorkspaceNameStore(db),
  });
}
