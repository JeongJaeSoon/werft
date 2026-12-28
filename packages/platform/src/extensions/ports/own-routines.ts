import type { RoutineScheduleInput } from "@werft-ai/contracts";

type Call = { sessionId: string; attemptId: string };

export type OwnRoutineWords = {
  name: string;
  instructions: string;
  schedule: RoutineScheduleInput;
  time_zone: string;
};

/** One of the person's routines, as their assistant reads it. */
export type OwnRoutine = {
  id: string;
  name: string;
  instructions: string;
  /** When it runs, in words, with its time zone. */
  runs: string;
  state: "draft" | "on" | "paused" | "ended";
  next_run_at: string | null;
};

/** What a change came to; `message` says why one was not made. */
export type OwnRoutineChange =
  /** `startAt`: where on the web the person starts a draft, once known. */
  | { outcome: "done"; routine: OwnRoutine; startAt?: string }
  /** The running turn is not one the person asked for themselves. */
  | { outcome: "not_asked" }
  | { outcome: "not_found" }
  | { outcome: "refused"; message: string };

/**
 * The routines of the one person a session of the assistant is for. Changes
 * are made in a turn that person asked for themselves, and in no other.
 */
export interface OwnRoutines {
  /** Whether the session is one of the assistant's. */
  availableTo(sessionId: string): Promise<boolean>;
  list(call: Call): Promise<OwnRoutine[]>;
  /**
   * Keeps the words as a draft, which runs only once the person started it;
   * `replaces` names the routine that then takes them.
   */
  draft(
    call: Call,
    words: OwnRoutineWords,
    replaces: string | null,
  ): Promise<OwnRoutineChange>;
  reschedule(
    call: Call,
    routineId: string,
    times: Pick<OwnRoutineWords, "schedule" | "time_zone">,
  ): Promise<OwnRoutineChange>;
  pause(call: Call, routineId: string): Promise<OwnRoutineChange>;
}
