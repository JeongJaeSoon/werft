import type {
  RoutineSchedule,
  RoutineScheduleInput,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import {
  nextRunAt,
  readRoutineSchedule,
  routineCounts,
} from "../routines/index.ts";

/**
 * What a propose_routine turn keeps: the model's reading of the routine the
 * person asked for, never the thread's text.
 */
export type ConversationRoutineDraft = {
  name: string;
  instructions: string;
  schedule: RoutineScheduleInput;
  timeZone: string;
  runTokenMax: number | null;
};

/**
 * A routine draft as its card shows it, read when the card is written: its
 * schedule, its next run, and the agent's routines on, with their runs
 * within a day, counted with this one on. Null when it has no run left, or
 * can no longer be read as one that runs.
 */
export function routineProposalCard(input: {
  draft: ConversationRoutineDraft;
  routines: readonly {
    state: string;
    schedule: RoutineSchedule;
    timeZone: RoutineTimeZone;
  }[];
  nowMs: number;
}): {
  schedule: RoutineSchedule;
  timeZone: RoutineTimeZone;
  nextRunAt: number;
  counts: { on: number; runsWithinDay: number };
} | null {
  const read = readRoutineSchedule(input.draft.schedule, input.draft.timeZone);
  if ("problem" in read) return null;
  const next = nextRunAt(read.schedule, read.timeZone, input.nowMs);
  if (next === null) return null;
  return {
    ...read,
    nextRunAt: next,
    counts: routineCounts(
      [...input.routines, { state: "on", ...read }],
      input.nowMs,
    ),
  };
}
