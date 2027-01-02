import { allowRulesRoute } from "./allow-rules.ts";
import { attachedEnvironmentRoute } from "./attached-environment.ts";
import { preparedEnvironmentRoute } from "./environment-build.ts";
import { imagePackagesRoute } from "./image-packages.ts";
import { privateRepositoriesRoute } from "./private-repositories.ts";
import { historyFetchRoute, startupReportRoute } from "./startup-report.ts";
import { toldErrorsRoute } from "./told-errors.ts";
import { sentFilesRoute } from "./turn-files.ts";
import { workspaceStampRoute } from "./workspace-stamp.ts";

/** The routes a worker calls after its claim that need no more than its scope. */
export const workerReportRoutes = {
  "/allow-rules": allowRulesRoute,
  "/attached-environment": attachedEnvironmentRoute,
  "/history-fetch": historyFetchRoute,
  "/image-packages": imagePackagesRoute,
  "/prepared-environment": preparedEnvironmentRoute,
  "/private-repositories": privateRepositoriesRoute,
  "/sent-files": sentFilesRoute,
  "/startup": startupReportRoute,
  "/told-errors": toldErrorsRoute,
  "/workspace-stamp": workspaceStampRoute,
} as const;
