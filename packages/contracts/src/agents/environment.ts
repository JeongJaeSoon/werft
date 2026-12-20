// An agent's environment for one repository: the commands that get a fresh
// folder ready, and the commands that start what keeps running. Plain types and
// constants only; where the commands are stored and who may change them are not
// decided here.

/** Commands that end (install, build, migrate), and commands that keep running. */
export const ENVIRONMENT_COMMAND_KINDS = ["prepare", "launch"] as const;
export type EnvironmentCommandKind = (typeof ENVIRONMENT_COMMAND_KINDS)[number];

/**
 * When a bundle runs. `first_start`: a new worker's first turn of a session
 * with no saved copy, so the folder was just cloned. `revival`: a new worker's
 * first turn of a session that has a saved copy, so nothing that was running
 * is still running.
 */
export const ENVIRONMENT_MOMENTS = ["first_start", "revival"] as const;
export type EnvironmentMoment = (typeof ENVIRONMENT_MOMENTS)[number];

/** Whether each bundle runs at each moment. */
export type EnvironmentSlots = {
  readonly [K in EnvironmentCommandKind]: {
    readonly [M in EnvironmentMoment]: boolean;
  };
};

/**
 * Whether the launch commands run on a session's first start by default. Off:
 * turning it on makes every session of the agent start its dev server.
 *
 * Waiting for the owner's answer (Orchestrator item 2677, question 2). If the
 * answer differs, change this constant and nothing else.
 */
export const FIRST_START_LAUNCH_DEFAULT = false;

/** What an unset slot means. */
export const DEFAULT_ENVIRONMENT_SLOTS: EnvironmentSlots = {
  prepare: { first_start: true, revival: true },
  launch: { first_start: FIRST_START_LAUNCH_DEFAULT, revival: true },
};

/**
 * An environment as stored: the two bundles, and the slots the admin set. A
 * slot left out follows DEFAULT_ENVIRONMENT_SLOTS, so a changed default reaches
 * every environment that never chose.
 */
export interface Environment {
  readonly prepare: readonly string[];
  readonly launch: readonly string[];
  readonly slots?: {
    readonly [K in EnvironmentCommandKind]?: {
      readonly [M in EnvironmentMoment]?: boolean;
    };
  };
}

/** Why a bundle was not run. */
export const ENVIRONMENT_FAILURE_REASONS = [
  // The agent's tool permission or auto mode refused the command.
  "refused",
  "command_failed",
  // The turn ended without saying what happened.
  "no_result",
] as const;
export type EnvironmentFailureReason =
  (typeof ENVIRONMENT_FAILURE_REASONS)[number];

/** What came of the commands a turn was told to run. */
export type EnvironmentResult =
  | { readonly ran: true }
  | { readonly ran: false; readonly reason: EnvironmentFailureReason };
