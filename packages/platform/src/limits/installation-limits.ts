import {
  type ExecutionSeatsBasis,
  MAX_TURN_SECONDS_MAX,
  PROVIDER_MAX_RETRIES_MAX,
  STORAGE_ACCOUNTED_CONTENT_VALUES,
} from "@werft-ai/contracts";
import { workspacePathOf } from "@werft-ai/contracts/console-menu";
import { integerSetting, settingProblems } from "@werft-ai/contracts/settings";

/**
 * Worker containers that may hold a slot at once, and where that number
 * came from. The scheduler settles it and writes it down; the API reads
 * what was written rather than the env.
 */
export type ExecutionSeats = { seats: number; basis: ExecutionSeatsBasis };

/** What an installation runs on when nothing else says. */
export const DEFAULT_EXECUTION_SEATS: ExecutionSeats = {
  seats: 10,
  basis: "default",
};

/** The limits an installation still takes from env, read by the scheduler. */
export type InstallationLimits = {
  executionSeats: ExecutionSeats;
};

/**
 * The limits the owner keeps in the console. Each decision reads them once
 * (a `Setting`) and holds that one read: another process's save reaches the
 * next decision, not one under way.
 */
export type SessionLimits = {
  /**
   * Retained content the installation may hold, in bytes. What counts is
   * listed at `STORAGE_ACCOUNTED_CONTENT`; the next input past it answers 413.
   */
  storageLimitBytes: number;
  /** A session that has spent this much is dispatched nothing further. */
  sessionCostLimitUsd: number;
  /**
   * Provider tokens a session may use over its lifetime, whatever they cost;
   * null when the installation sets none. Past it the session is stopped
   * exactly where the cost limit stops it.
   */
  sessionTokenLimit: number | null;
};

/**
 * A fixed value, or a read asked at each decision so a save applies to the
 * next one. A read that fails refuses that decision.
 */
export type Setting<T> = T | (() => Promise<T>);

export function readSetting<T>(setting: Setting<T>): Promise<T> {
  return typeof setting === "function"
    ? (setting as () => Promise<T>)()
    : Promise.resolve(setting);
}

/**
 * What an installation setting sets is refused: nothing it accepts is saved,
 * or the settings have not been read for longer than a stale value may be
 * used. Never answered with a default nobody chose.
 */
export class InstallationConfigUnavailableError extends Error {
  constructor(readonly key: string | null) {
    super(
      key === null
        ? "the installation settings could not be read"
        : `${key} has no value this release accepts; save it in ${workspacePathOf("limits").en}`,
    );
  }
}

export type InstallationLimitsEnvironment = {
  EXECUTION_SLOT_LIMIT?: string | undefined;
  [name: string]: string | undefined;
};

/**
 * What the storage limit counts today: the UTF-8 bytes of every input
 * message a session was given. Events, checkpoint objects and worker disks
 * are not in it — refusing an event batch would strand the turn that wrote
 * it, and a worker's disk has its own quota.
 */
export const STORAGE_ACCOUNTED_CONTENT = STORAGE_ACCOUNTED_CONTENT_VALUES;

/** The widest worker limits the console takes. */
export const MAX_PROVIDER_RETRIES = PROVIDER_MAX_RETRIES_MAX;
export const MAX_TURN_SECONDS_CEILING = MAX_TURN_SECONDS_MAX;

/**
 * How long one turn runs before it goes on in a new one. No setting changes
 * it: a change would replace every worker, since each is started with it.
 */
export const TURN_TIME_SECONDS = 3600;

export class InstallationConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid installation limits: ${problems.join("; ")}`);
  }
}

/** Every problem at once, so an operator fixes the file in one pass. */
export function installationLimitProblems(
  environment: InstallationLimitsEnvironment,
): string[] {
  return parseAll(environment).problems;
}

export function installationLimitsFromEnv(
  environment: InstallationLimitsEnvironment,
): InstallationLimits {
  const { limits, problems } = parseAll(environment);
  if (problems.length > 0) throw new InstallationConfigError(problems);
  return limits as InstallationLimits;
}

function parseAll(environment: InstallationLimitsEnvironment): {
  limits: {
    [K in keyof InstallationLimits]: InstallationLimits[K] | undefined;
  };
  problems: string[];
} {
  const { problems, read } = settingProblems();
  const limits = {
    executionSeats:
      environment.EXECUTION_SLOT_LIMIT === undefined
        ? DEFAULT_EXECUTION_SEATS
        : read(
            (): ExecutionSeats => ({
              // Zero is a real setting: admit and queue everything, launch
              // nothing.
              seats: integerSetting(environment, "EXECUTION_SLOT_LIMIT", {
                min: 0,
                max: 10_000,
              }),
              basis: "configured",
            }),
          ),
  };
  return { limits, problems };
}

/** What a session has used, as `sessions` keeps it. */
export type SessionSpend = { costUsd: number; providerTokens: number };

/** The limits a session's spend is held to. */
export type SessionBudget = { costUsd: number; tokens: number | null };

/**
 * A session that counts no cost pauses between turns each time its provider
 * tokens grow by this much past where it last paused for them. A constant,
 * not a setting: the session's token limit, when one is set, comes first.
 */
export const UNMETERED_PAUSE_EVERY_TOKENS = 10_000_000;

export function sessionBudgetOf(
  limits: Pick<SessionLimits, "sessionCostLimitUsd" | "sessionTokenLimit">,
): SessionBudget {
  return {
    costUsd: limits.sessionCostLimitUsd,
    tokens: limits.sessionTokenLimit,
  };
}

/**
 * The one budget predicate every gate uses: a limit is reached once spend
 * gets to it. db's `withinBudget` is its SQL form, held to it by a test.
 */
export function limitsReached(
  spend: SessionSpend,
  budget: SessionBudget,
): { cost: boolean; tokens: boolean } {
  return {
    cost: spend.costUsd >= budget.costUsd,
    tokens: budget.tokens !== null && spend.providerTokens >= budget.tokens,
  };
}

export function budgetExceeded(
  spend: SessionSpend,
  budget: SessionBudget,
): boolean {
  const reached = limitsReached(spend, budget);
  return reached.cost || reached.tokens;
}
