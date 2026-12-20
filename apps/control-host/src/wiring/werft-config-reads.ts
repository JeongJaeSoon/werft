import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubApi,
  type GitHubConfigReadGate,
  readWerftConfig,
  type WerftConfigKey,
  type WerftConfigMemory,
  type WerftConfigRepository,
} from "@werft-ai/platform";

/**
 * Reads a repository branch's `.werft/config.yaml` through the GitHub gate,
 * with the repository's own App and contents:read. Only the api role calls
 * it: the scheduler has no GitHub grant and reads the memory instead.
 */
export function wireWerftConfigReads(deps: {
  /** Read at each read: the gate is wired after its callers. */
  gate: () => GitHubConfigReadGate;
  memory: WerftConfigMemory;
  logger: StructuredLogger;
  now?: () => Date;
}) {
  return (key: WerftConfigKey) => {
    // One grant for the whole read, taken on its first call.
    let api: Promise<GitHubApi> | undefined;
    const granted = () => {
      api ??= deps
        .gate()
        .configRead({
          workspaceId: key.workspaceId,
          repositoryId: key.repositoryId,
        })
        .then((read) => {
          if (read === null) throw new Error("repository is not on GitHub");
          return read.api;
        });
      return api;
    };
    const repository: WerftConfigRepository = {
      getBranchHead: async (branch) => (await granted()).getBranchHead(branch),
      readTree: async (sha) => (await granted()).readTree(sha),
      readBlob: async (sha) => (await granted()).readBlob(sha),
    };
    return readWerftConfig(
      {
        repository,
        memory: deps.memory,
        now: deps.now ?? (() => new Date()),
        logger: deps.logger,
      },
      key,
    );
  };
}
