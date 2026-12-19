import type {
  ImagePackagesRequest,
  ImagePackagesResponse,
  StartupReportRequest,
  WorkerScope,
} from "@werft-ai/contracts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import {
  recordWorkerStartup,
  type WorkerStartupReportDeps,
} from "./worker-startup-report.ts";

/**
 * The calls a worker makes to report what it found, each fenced like every
 * post-claim call: the gateway's scope check turns the token and the body
 * into the fence, then the report is kept or recorded under it.
 */
export function workerReportCalls<Principal>(
  requireScope: (principal: Principal, scope: WorkerScope) => WorkerFence,
  keepImagePackages: (
    fence: WorkerFence,
    request: ImagePackagesRequest,
  ) => Promise<ImagePackagesResponse>,
  startups: WorkerStartupReportDeps | undefined,
) {
  return {
    imagePackages: (principal: Principal, request: ImagePackagesRequest) =>
      keepImagePackages(requireScope(principal, request), request),

    startup: (principal: Principal, request: StartupReportRequest) =>
      recordWorkerStartup(startups, requireScope(principal, request), request),
  };
}
