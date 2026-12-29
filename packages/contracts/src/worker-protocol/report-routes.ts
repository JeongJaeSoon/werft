import { attachedEnvironmentRoute } from "./attached-environment.ts";
import { imagePackagesRoute } from "./image-packages.ts";
import { privateRepositoriesRoute } from "./private-repositories.ts";
import { startupReportRoute } from "./startup-report.ts";
import { workspaceStampRoute } from "./workspace-stamp.ts";

/** The routes a worker calls after its claim that need no more than its scope. */
export const workerReportRoutes = {
  "/attached-environment": attachedEnvironmentRoute,
  "/image-packages": imagePackagesRoute,
  "/private-repositories": privateRepositoriesRoute,
  "/startup": startupReportRoute,
  "/workspace-stamp": workspaceStampRoute,
} as const;
