import type { StructuredLogger } from "@werft-ai/observability";
import {
  type GitHubConfigRead,
  type GitHubConfigReadGate,
  readWerftConfig,
  type WerftConfigMemory,
  type WerftConfigReadResult,
} from "@werft-ai/platform";

/** Only the API role opens a grant. The scheduler reads the memory. */
export function wireWerftConfigReads(deps: {
  catalog: { repositories: Readonly<Record<string, { branch: string }>> };
  gate: GitHubConfigReadGate;
  memory: WerftConfigMemory;
  logger: Pick<StructuredLogger, "warn">;
  now?: () => Date;
}) {
  return async ({
    workspaceId,
    repositoryId,
  }: GitHubConfigRead): Promise<WerftConfigReadResult> => {
    const { repositories } = deps.catalog;
    const entry = Object.hasOwn(repositories, repositoryId)
      ? repositories[repositoryId]
      : undefined;
    if (!entry)
      return {
        config: null,
        outcome: "unreachable",
        reason: "unreachable",
        line: null,
      };
    return readWerftConfig(
      {
        repository: () => deps.gate.configRead({ workspaceId, repositoryId }),
        memory: deps.memory,
        now: deps.now ?? (() => new Date()),
        logger: deps.logger,
      },
      { workspaceId, repositoryId, branch: entry.branch },
    );
  };
}
