import type {
  DockerPolicy,
  WerftConfig,
  WerftConfigReadOutcome,
} from "@werft-ai/contracts";
import { mergeWerftConfigs } from "../agents/werft-config/merge.ts";
import type { InstalledIsolation } from "./ports/execution-backend.ts";
import type { WorkerIsolationChoice } from "./worker-isolation.ts";

export interface RepositoryLaunchInput {
  repositoryId: string;
  branch: string;
  goodAt: string | null;
  outcome: WerftConfigReadOutcome;
  /** The commit of the config in use, which can precede the latest read. */
  good: { commit: string; config: WerftConfig } | null;
}

/** Shared by planning and by an attachment deciding whether to switch. */
export function repositoryEnvironment(
  choice: WorkerIsolationChoice,
  repositories: readonly RepositoryLaunchInput[],
  policy: DockerPolicy,
  installed: InstalledIsolation,
) {
  const { docker, tools, conflicts } = mergeWerftConfigs(
    repositories.flatMap(({ repositoryId, good }) =>
      good ? [{ repositoryId, config: good.config }] : [],
    ),
    { connectionNames: new Set() },
  );
  const available = installed.docker === true && installed.highest;
  const enable = docker.enabled && policy === "repository" && available;
  const decision = enable
    ? ({
        kind: "launch",
        level: "highest",
        runtime: "highest",
        deviation: null,
        decidedBy: "repository_file",
      } as const)
    : choice;
  // Never copy the full input to a plan: commands and env belong to the turn.
  return {
    decision,
    docker: enable,
    dockerRequested: docker.enabled,
    dockerPolicy: policy,
    dockerDeviation:
      !docker.enabled || enable
        ? null
        : policy === "blocked"
          ? ("docker_blocked" as const)
          : ("docker_unavailable" as const),
    tools,
    conflicts,
    toolDeviation: Object.keys(tools).length
      ? ("tool_image_unavailable" as const)
      : null,
    repositoryConfigs: repositories.map(
      ({ repositoryId, branch, goodAt, outcome, good }) => ({
        repositoryId,
        branch,
        goodAt,
        outcome,
        commit: good?.commit ?? null,
        docker: good?.config.docker ?? false,
        tools: !!good && Object.keys(good.config.tools).length > 0,
      }),
    ),
  };
}

export type RepositoryEnvironment = Omit<
  ReturnType<typeof repositoryEnvironment>,
  "decision"
>;
