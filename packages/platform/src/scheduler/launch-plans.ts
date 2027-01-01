import { DEFAULT_SECURITY_LEVEL } from "@werft-ai/contracts";
import type {
  SchedulerLogger,
  SchedulerOptions,
  SchedulerRunSummary,
} from "./options.ts";
import {
  type InstalledIsolation,
  lowestOf,
} from "./ports/execution-backend.ts";
import type {
  LaunchPlanCandidate,
  LaunchPlanRecord,
  SchedulerStore,
} from "./ports/scheduler-store.ts";
import { repositoryEnvironment } from "./repository-environment.ts";
import { chooseWorkerIsolation } from "./worker-isolation.ts";

/** How many sessions one planning step plans; the rest wait for the next pass. */
export const LAUNCH_PLAN_BATCH = 100;

/** The sessions one planning step wrote for, held, or could not write for. */
export type LaunchPlanning = {
  written: string[];
  /** Written as a hold: the installation lacks the runtime the agent or its lowest level needs. */
  held: string[];
  failed: string[];
};

/**
 * The row for one candidate: what `chooseWorkerIsolation` decided for the
 * agent's level and the installation. A hold names the installation as its
 * decider: it lacks the runtime the agent or its own lowest level needs.
 */
export function planRowOf(
  candidate: LaunchPlanCandidate,
  installed: InstalledIsolation,
): LaunchPlanRecord {
  const { repositoryInput, ...session } = candidate;
  const isolation = chooseWorkerIsolation({
    installed,
    agentLevel: candidate.agentLevel ?? DEFAULT_SECURITY_LEVEL,
    lowest: lowestOf(installed),
  });
  const { decision: choice, ...environment } = repositoryEnvironment(
    isolation,
    repositoryInput?.repositories ?? [],
    repositoryInput?.policy ?? "blocked",
    installed,
  );
  const base = {
    ...session,
    installed,
    level: choice.level,
    ...(repositoryInput ? { environment } : {}),
  };
  return choice.kind === "launch"
    ? {
        ...base,
        outcome: "launch",
        runtime: choice.runtime,
        deviation: choice.deviation,
        decidedBy: choice.decidedBy,
      }
    : {
        ...base,
        outcome: "hold",
        runtime: null,
        deviation: choice.reason,
        decidedBy: "installation",
      };
}

export type Planning = Pick<
  SchedulerRunSummary,
  "launchPlansHeld" | "launchPlansWritten" | "planFailed"
>;

/**
 * Writes the launch plans of the sessions waiting for a worker. A failure
 * does not stop the pass: it launches the sessions that already have a plan,
 * and says so in its summary.
 */
export async function planLine(
  options: Pick<SchedulerOptions, "store" | "installedIsolation" | "logger">,
): Promise<Planning> {
  try {
    const planned = await writeLaunchPlans({
      store: options.store,
      installed: options.installedIsolation,
      logger: options.logger,
    });
    return {
      launchPlansHeld: planned.held,
      launchPlansWritten: planned.written,
      planFailed: planned.failed.length > 0,
    };
  } catch (error) {
    options.logger.error("Launch plans not written", {
      error,
    });
    return { launchPlansHeld: [], launchPlansWritten: [], planFailed: true };
  }
}

/**
 * Plans the launch of the sessions waiting for a worker: before a launch is
 * reserved, each has a plan saying which runtime its worker gets, or that it
 * waits. A session whose plan already says what it would now is left as it is.
 * One session that cannot be written for is reported and the rest go on; a
 * store that cannot even list throws.
 */
export async function writeLaunchPlans(input: {
  store: Pick<SchedulerStore, "sessionsToPlan" | "recordLaunchPlan">;
  installed: InstalledIsolation;
  logger: SchedulerLogger;
}): Promise<LaunchPlanning> {
  const { installed, logger, store } = input;
  const result: LaunchPlanning = { written: [], held: [], failed: [] };
  const candidates = await store.sessionsToPlan({
    installed,
    limit: LAUNCH_PLAN_BATCH,
  });
  for (const candidate of candidates) {
    let plan: LaunchPlanRecord;
    try {
      plan = planRowOf(candidate, installed);
      if ((await store.recordLaunchPlan(plan)) !== "written") continue;
    } catch (error) {
      logger.error("Launch plan not written", {
        session_id: candidate.sessionId,
        error,
      });
      result.failed.push(candidate.sessionId);
      continue;
    }
    result.written.push(candidate.sessionId);
    if (plan.outcome === "hold") {
      result.held.push(candidate.sessionId);
      // Said once, as the hold is written; while it lasts the plan is
      // unchanged and nothing more is written or logged.
      logger.warn(
        "Session held: the installation lacks the runtime its agent needs",
        {
          session_id: candidate.sessionId,
          reason: plan.deviation,
        },
      );
    }
  }
  return result;
}
