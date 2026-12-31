import type { RoutineSkipReason } from "./routines.ts";

// A person's own routine with the assistant: its results go to their DM.
// Types only, as in routines.ts.

/**
 * `draft`: the assistant wrote it and its person has not started it, so it
 * never runs. The rest are as an agent's routine's.
 */
export type PersonRoutineState = "draft" | "on" | "paused" | "ended";

/**
 * The person stopped it, or it stopped itself after misses in a row, or
 * because the person could not use the assistant when its time came. It turns
 * on again only by the person.
 */
export type PersonRoutinePausedReason = "person" | "misses" | "unable";

/** Why a scheduled time did not run through, as an agent's routine says it. */
export type PersonRoutineRunReason = Extract<
  RoutineSkipReason,
  | "previous_run_open"
  | "server_down"
  | "failed"
  | "agent_stopped"
  | "budget_refused"
  | "budget_zero"
  | "provider_refused"
>;
