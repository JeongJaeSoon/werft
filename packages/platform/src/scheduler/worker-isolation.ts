import type {
  IsolationDeviation,
  SecurityLevel,
  WorkerRuntime,
} from "@werft-ai/contracts";

export interface InstalledWorkerRuntimes {
  readonly standard: boolean;
  readonly highest: boolean;
}

type UnavailableReason = Extract<
  IsolationDeviation,
  "standard_unavailable" | "highest_unavailable"
>;

export type WorkerIsolationChoice =
  | {
      readonly kind: "launch";
      readonly level: SecurityLevel;
      readonly runtime: WorkerRuntime;
      readonly deviation: null | UnavailableReason;
      /** `installation` when the installation, not the agent's setting, decided. */
      readonly decidedBy: "agent_setting" | "installation";
    }
  | {
      readonly kind: "hold";
      readonly level: SecurityLevel;
      readonly reason: UnavailableReason;
    };

const STRENGTH: Record<SecurityLevel | WorkerRuntime, number> = {
  reduced: 0,
  default: 0,
  standard: 1,
  highest: 2,
};

/**
 * Which fence a session's worker is launched in, from what the installation
 * has, its lowest level, and the level the agent asks for.
 *
 * A launch never gets a weaker runtime than its level asks for without
 * saying why (`deviation`), and never one weaker than `lowest`. Standard
 * without a standard runtime falls back to the node's default runtime.
 * Highest without a highest runtime falls back to the standard runtime, and
 * only when the installation has that one: with neither, highest holds,
 * since launching it in the node's default runtime would be a silent drop of
 * two steps. An agent below `lowest` is raised to it. Whatever would land
 * below `lowest` holds instead, naming the lowest level as unavailable.
 * `level` is always the agent's own.
 */
export function chooseWorkerIsolation(input: {
  readonly installed: InstalledWorkerRuntimes;
  readonly agentLevel: SecurityLevel;
  readonly lowest: SecurityLevel;
}): WorkerIsolationChoice {
  const { agentLevel, lowest } = input;
  const raised = STRENGTH[lowest] > STRENGTH[agentLevel];
  const choice = chooseFor(input.installed, raised ? lowest : agentLevel);
  if (choice.kind === "hold" || STRENGTH[choice.runtime] < STRENGTH[lowest]) {
    return {
      kind: "hold",
      level: agentLevel,
      reason:
        lowest === "reduced" && choice.kind === "hold"
          ? choice.reason
          : `${lowest === "highest" ? "highest" : "standard"}_unavailable`,
    };
  }
  return raised
    ? { ...choice, level: agentLevel, decidedBy: "installation" }
    : choice;
}

function chooseFor(
  installed: InstalledWorkerRuntimes,
  agentLevel: SecurityLevel,
): WorkerIsolationChoice {
  switch (agentLevel) {
    case "reduced":
      return launch("reduced", "default");
    case "standard":
      return installed.standard
        ? launch("standard", "standard")
        : {
            ...launch("standard", "default"),
            deviation: "standard_unavailable",
            decidedBy: "installation",
          };
    case "highest":
      if (installed.highest) return launch("highest", "highest");
      return installed.standard
        ? {
            ...launch("highest", "standard"),
            deviation: "highest_unavailable",
            decidedBy: "installation",
          }
        : { kind: "hold", level: "highest", reason: "highest_unavailable" };
    default: {
      const unknownLevel: never = agentLevel;
      throw new Error(`unknown isolation level: ${String(unknownLevel)}`);
    }
  }
}

function launch(
  level: SecurityLevel,
  runtime: WorkerRuntime,
): Extract<WorkerIsolationChoice, { kind: "launch" }> {
  return {
    kind: "launch",
    level,
    runtime,
    deviation: null,
    decidedBy: "agent_setting",
  };
}
