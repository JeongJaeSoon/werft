import { imagePackagesRoute } from "./image-packages.ts";
import { startupReportRoute } from "./startup-report.ts";

/** The routes a worker reports on after its claim, for the server to keep. */
export const workerReportRoutes = {
  "/image-packages": imagePackagesRoute,
  "/startup": startupReportRoute,
} as const;
