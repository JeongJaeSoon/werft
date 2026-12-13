import type { RoutineSchedule, RoutineTimeZone } from "@werft-ai/contracts";
import { AppError } from "@werft-ai/runtime-core";

// Times are epoch ms, read on the database's clock.

/** `paused` says why in `pausedReason`; `deleted` keeps the row and its runs. */
export type RoutineState = "on" | "paused" | "deleted";
/** A person stopped it, or it stopped itself after runs missed in a row. */
export type RoutinePausedReason = "person" | "misses";
/** `skipped` is recorded ended; only `open` moves, to `ended` or `failed`. */
export type RoutineRunState = "open" | "ended" | "skipped" | "failed";
export type RoutineSkipReason = "previous_run_open" | "server_down" | "failed";

export type RoutineRecord = {
  id: string;
  workspaceId: string;
  agentId: string;
  /** Kept as a record after the account is gone. */
  createdByUserId: string | null;
  name: string;
  instructions: string;
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  installationId: string;
  channelId: string;
  /** The thread its runs write in; null: a new thread under a notice each run. */
  threadTs: string | null;
  /** Tokens one run may use before its session pauses; null: no such pause. */
  runTokenMax: number | null;
  state: RoutineState;
  pausedReason: RoutinePausedReason | null;
  /** Null once no run is left, as after a one-time routine's run. */
  nextRunAt: number | null;
  consecutiveMisses: number;
  createdAt: number;
  deletedAt: number | null;
};

export type RoutineCreateInput = Pick<
  RoutineRecord,
  | "id"
  | "workspaceId"
  | "agentId"
  | "createdByUserId"
  | "name"
  | "instructions"
  | "schedule"
  | "timeZone"
  | "installationId"
  | "channelId"
  | "threadTs"
  | "runTokenMax"
  | "nextRunAt"
>;

export type RoutineRunRecord = {
  id: string;
  routineId: string;
  scheduledAt: number;
  state: RoutineRunState;
  /** Set exactly when `skipped`. */
  reason: RoutineSkipReason | null;
  /** Scheduled times a `server_down` record covers; 0 on every other row. */
  missedCount: number;
  /** The run's notice in the channel, or its first line in the thread. */
  noticeTs: string | null;
  /** Several runs of a thread routine name the same session. */
  sessionId: string | null;
  /** The turn the run put in its session. */
  turnSequence: number | null;
  /** The session's provider tokens when the run opened. */
  sessionTokensAtStart: number | null;
  endedAt: number | null;
};

export type ClaimedRoutine = {
  routine: RoutineRecord;
  nowMs: number;
  /** The routine has a run still `open`. */
  previousRunOpen: boolean;
};

/** What a pass does with the routine it holds: `routineTick`'s answer. */
export type RoutineClaimDecision = {
  start: number | null;
  skipped: { at: number; reason: RoutineSkipReason; count: number } | null;
  nextRunAt: number | null;
  /** The skip counts toward the misses in a row that pause a routine. */
  countsAsMiss: boolean;
};

export type RoutineClaim = {
  routine: RoutineRecord;
  /** Null when the decision recorded nothing or the time already had its run. */
  run: RoutineRunRecord | null;
};

export type RoutineRunSession = {
  sessionId: string;
  sessionTokensAtStart: number;
  turnSequence: number | null;
  noticeTs: string | null;
};

/** A move the state table does not allow, such as anything out of `deleted`. */
export class RoutineTransitionRefusedError extends AppError {
  constructor(
    readonly subject: "routine" | "run",
    readonly id: string,
    readonly to: string,
  ) {
    super("conflict", `routine store: ${subject} ${id} cannot move to ${to}`);
  }
}

export interface RoutineStore {
  /** Inserts the routine `on`. */
  create(input: RoutineCreateInput): Promise<RoutineRecord>;
  find(workspaceId: string, routineId: string): Promise<RoutineRecord | null>;
  /**
   * Holds one `on` routine whose next run time has come, skipping any another
   * pass holds, and in the same transaction records what `decide` says: at
   * most one run per scheduled time, the next run time, the misses in a row.
   * Null when none is due.
   */
  claim(
    decide: (claimed: ClaimedRoutine) => RoutineClaimDecision,
  ): Promise<RoutineClaim | null>;
  /** `on` to `paused`. */
  pause(routineId: string, reason: RoutinePausedReason): Promise<RoutineRecord>;
  /** `paused` to `on` from `nextRunAt`, with no misses in a row. */
  resume(routineId: string, nextRunAt: number | null): Promise<RoutineRecord>;
  /** `on` or `paused` to `deleted`. */
  remove(routineId: string): Promise<RoutineRecord>;
  /** Notes the session an `open` run put its turn in. */
  attachRunSession(
    runId: string,
    session: RoutineRunSession,
  ): Promise<RoutineRunRecord>;
  /**
   * `open` to `ended`, which clears the misses in a row, or to `failed`,
   * which adds one.
   */
  finishRun(
    runId: string,
    state: "ended" | "failed",
  ): Promise<RoutineRunRecord>;
  /** The routine's runs, newest scheduled time first. */
  runs(routineId: string): Promise<RoutineRunRecord[]>;
}
