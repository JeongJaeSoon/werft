import type {
  AllowRulesRequest,
  AllowRulesResponse,
  AttachedEnvironmentRequest,
  AttachedEnvironmentResponse,
  HistoryFetchRequest,
  HistoryFetchResponse,
  ImagePackagesRequest,
  ImagePackagesResponse,
  PreparedEnvironmentRequest,
  PreparedEnvironmentResponse,
  PrivateRepositoriesRequest,
  PrivateRepositoriesResponse,
  StartupReportRequest,
  WorkerScope,
  WorkspaceStampRequest,
  WorkspaceStampResponse,
} from "@werft-ai/contracts";
import type { GitHubGate } from "../github/ports/github-gate.ts";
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
  // Auto mode's allow rules for the fence's session. Absent, there are none.
  allowRules?: (fence: WorkerFence) => Promise<readonly string[]>;
  // The values of the repositories attached under the fence's attempt.
  // Absent, there are none.
  attachedEnvironment?: (
    fence: WorkerFence,
  ) => Promise<AttachedEnvironmentResponse["repositories"]>;
  // What the repository starts from for the fence's session. Absent, every
  // one starts from scratch.
  preparedEnvironment?: (of: {
    sessionId: string;
    attemptId: string;
    repositoryId: string;
    arch: string;
    compares: boolean;
  }) => Promise<PreparedEnvironmentResponse["environment"]>;
  // Absent, no repository is known to be private.
  github?: Pick<GitHubGate, "privateRepositories">;
  // Records whether the attempt's restore is long at fetching history. Absent,
  // nobody is told of it.
  historyFetches?: (fence: WorkerFence, fetching: boolean) => Promise<void>;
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
 * The calls a worker makes to report what it found or ask what it is due,
 * each fenced like every post-claim call: the gateway's scope check turns the
 * token and the body into the fence, and the call is answered under it.
 */
export function workerReportCalls<Principal>(
  requireScope: (principal: Principal, scope: WorkerScope) => WorkerFence,
  keepImagePackages: (
    fence: WorkerFence,
    request: ImagePackagesRequest,
  ) => Promise<ImagePackagesResponse>,
  {
    allowRules,
    attachedEnvironment,
    github,
    historyFetches,
    preparedEnvironment,
    startups,
    workspaceStamps,
  }: WorkerReportDeps,
) {
  return {
    allowRules: async (
      principal: Principal,
      request: AllowRulesRequest,
    ): Promise<AllowRulesResponse> => {
      const fence = requireScope(principal, request);
      return { rules: [...((await allowRules?.(fence)) ?? [])] };
    },

    attachedEnvironment: async (
      principal: Principal,
      request: AttachedEnvironmentRequest,
    ): Promise<AttachedEnvironmentResponse> => {
      const fence = requireScope(principal, request);
      return { repositories: (await attachedEnvironment?.(fence)) ?? [] };
    },

    preparedEnvironment: async (
      principal: Principal,
      request: PreparedEnvironmentRequest,
    ): Promise<PreparedEnvironmentResponse> => {
      const { sessionId, attemptId } = requireScope(principal, request);
      const { repository_id: repositoryId, arch, compares = false } = request;
      const environment = await preparedEnvironment?.({
        sessionId,
        attemptId,
        repositoryId,
        arch,
        compares,
      });
      return { environment: environment ?? null };
    },

    privateRepositories: async (
      principal: Principal,
      request: PrivateRepositoriesRequest,
    ): Promise<PrivateRepositoriesResponse> => {
      const { sessionId } = requireScope(principal, request);
      const every = request.every === true;
      const known = await github?.privateRepositories?.(sessionId, {
        toAttach: every,
      });
      return {
        repositories: [...(known?.names ?? [])],
        ...(every ? { every: known?.every === true } : {}),
      };
    },

    historyFetch: async (
      principal: Principal,
      request: HistoryFetchRequest,
    ): Promise<HistoryFetchResponse> => {
      await historyFetches?.(
        requireScope(principal, request),
        request.fetching,
      );
      return {};
    },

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
