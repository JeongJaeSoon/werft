import type {
  IsolationDeviation,
  SecurityLevel,
  WorkerRuntime,
} from "@werft-ai/contracts";

export interface InstalledWorkerRuntimes {
  readonly standard: boolean;
  readonly highest: boolean;
}

export type WorkerIsolationChoice =
  | {
      readonly kind: "launch";
      readonly level: SecurityLevel;
      readonly runtime: WorkerRuntime;
      readonly deviation: null | Extract<
        IsolationDeviation,
        "standard_unavailable" | "highest_unavailable"
      >;
      /** `installation` when the installation, not the agent's setting, decided. */
      readonly decidedBy: "agent_setting" | "installation";
    }
  | {
      readonly kind: "hold";
      readonly level: "highest";
      readonly reason: Extract<IsolationDeviation, "highest_unavailable">;
    };

/**
 * Which fence a session's worker is launched in, from what the installation
 * has and the level the agent asks for.
 *
 * A launch never gets a weaker runtime than its level asks for without
 * saying why (`deviation`). Standard without a standard runtime falls back to
 * the node's default runtime. Highest without a highest runtime falls back to
 * the standard runtime, and only when the installation has that one. With
 * neither, highest holds: launching it in the node's default runtime would
 * be a silent drop of two steps.
 */
export function chooseWorkerIsolation(input: {
  readonly installed: InstalledWorkerRuntimes;
  readonly agentLevel: SecurityLevel;
}): WorkerIsolationChoice {
  const { installed, agentLevel } = input;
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
      throw new Error(`unknown isolation level:${String(unknownLevel)}`);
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
