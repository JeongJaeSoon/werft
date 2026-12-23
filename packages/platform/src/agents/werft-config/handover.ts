import type { WerftConfigMoment } from "@werft-ai/contracts";
import { usableEnv } from "./env.ts";
import {
  type EnvironmentRun,
  environmentHash,
  environmentLine,
  environmentMoment,
  environmentStopped,
  type RepositoryCommands,
  type TurnHandOver,
} from "./environment-rule.ts";
import { mergeWerftConfigs, type RepositoryConfig } from "./merge.ts";

export interface CommandSource extends RepositoryConfig {
  commit: string;
  handedOver: boolean;
  runs: readonly EnvironmentRun[];
}

type Destination =
  | { kind: "attachment"; repositoryId: string }
  | ({ kind: "worker"; acceptsEnvironment: boolean } & Omit<
      TurnHandOver,
      "repositoryHandedOver"
    >);

interface Delivery {
  repositoryId: string;
  commit: string;
  moment: WerftConfigMoment;
  environmentHash: string;
}

/** Only deliveries and skip reasons are safe to put in the session history. */
export function repositoryHandover(
  sources: readonly CommandSource[],
  options: {
    destination: Destination;
    connectionNames: ReadonlySet<string>;
    shell: boolean;
    reportsResults: boolean;
  },
) {
  const { destination, shell, connectionNames } = options;
  const merged = mergeWerftConfigs(sources, { connectionNames });
  const commands: RepositoryCommands[] = [];
  const deliveries: Delivery[] = [];
  const instructions: string[] = [];
  const toEngine =
    destination.kind === "worker" &&
    destination.attemptId !== destination.previousTurnAttemptId &&
    destination.acceptsEnvironment;
  const environment = toEngine
    ? Object.entries(merged.env).map(([name, value]) => ({
        name,
        value,
        source: "repository_file" as const,
      }))
    : [];

  for (const source of sources) {
    const { repositoryId, commit, config, handedOver, runs } = source;
    if (
      destination.kind === "attachment" &&
      destination.repositoryId !== repositoryId
    )
      continue;
    const moment =
      destination.kind === "attachment"
        ? "session_start"
        : environmentMoment({
            ...destination,
            repositoryHandedOver: handedOver,
          });
    if (!moment || !shell) continue;

    // Existing engines cannot receive new variables. Give them only the
    // values that passed the same filter, scoped to this repository.
    const env = toEngine
      ? merged.envOverrides[repositoryId]
      : usableEnv(config.env, { connectionNames }).env;
    if (env && Object.keys(env).length) {
      instructions.push(
        `Use these environment values only for commands in ${JSON.stringify(repositoryId)}: ${JSON.stringify(env)}`,
      );
    }

    const hash = environmentHash(config);
    if (environmentStopped(runs, hash)) continue;
    const group = {
      name: repositoryId,
      moment,
      setup: config.setup,
      start: config.start,
    };
    if (!environmentLine([group])) continue;
    commands.push(group);
    deliveries.push({ repositoryId, commit, moment, environmentHash: hash });
  }

  const line = environmentLine(commands, destination.kind === "attachment");
  if (line) {
    instructions.push(
      "These commands come from .werft/config.yaml. Apply the usual shell permissions and approval rules.",
      line,
    );
    if (options.reportsResults)
      instructions.push(
        "Use report_repository_commands for each repository with its name and outcome (succeeded, refused or failed). Do not include command output.",
      );
  }
  return {
    instructions: instructions.length ? instructions.join("\n") : null,
    deliveries,
    environment,
    skippedEnv: merged.skippedEnv,
  };
}
