import type {
  ImagePackagesRequest,
  ImagePackagesResponse,
  StartupReportRequest,
  WorkerScope,
  WorkspaceStampRequest,
  WorkspaceStampResponse,
} from "@werft-ai/contracts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import {
  recordWorkerStartup,
  type WorkerStartupReportDeps,
} from "./worker-startup-report.ts";

// What a volume is sealed as: the checkpoint it restores, and its contents.
export type WorkspaceSeal = {
  revision: number;
  manifestSha256: string;
  fingerprint: string;
  instructionsCommit?: string;
};

export type WorkerReportDeps = {
  // Absent, `/startup` reports are answered and not recorded.
  startups?: WorkerStartupReportDeps;
  // Seals under the fence: the nonce, or null where it is refused. Absent,
  // no volume is ever sealed.
  workspaceStamps?: (
    fence: WorkerFence,
    seal: WorkspaceSeal,
  ) => Promise<string | null>;
};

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
  { startups, workspaceStamps }: WorkerReportDeps,
) {
  return {
    imagePackages: (principal: Principal, request: ImagePackagesRequest) =>
      keepImagePackages(requireScope(principal, request), request),

    startup: (principal: Principal, request: StartupReportRequest) =>
      recordWorkerStartup(startups, requireScope(principal, request), request),

    workspaceStamp: async (
      principal: Principal,
      request: WorkspaceStampRequest,
    ): Promise<WorkspaceStampResponse> => {
      const fence = requireScope(principal, request);
      const commit = request.instructions_commit;
      const nonce = await workspaceStamps?.(fence, {
        revision: request.revision,
        manifestSha256: request.manifest_sha256,
        fingerprint: request.fingerprint,
        ...(commit === undefined ? {} : { instructionsCommit: commit }),
      });
      return nonce ? { nonce } : {};
    },
  };
}
