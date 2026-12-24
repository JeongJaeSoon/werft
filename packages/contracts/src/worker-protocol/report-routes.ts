import { imagePackagesRoute } from "./image-packages.ts";
import { startupReportRoute } from "./startup-report.ts";
import { workspaceStampRoute } from "./workspace-stamp.ts";

/** The routes a worker reports on after its claim, for the server to keep. */
export const workerReportRoutes = {
  "/image-packages": imagePackagesRoute,
  "/startup": startupReportRoute,
  "/workspace-stamp": workspaceStampRoute,
} as const;
