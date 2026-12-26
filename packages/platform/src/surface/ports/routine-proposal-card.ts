import type { AnswerChannelsRead, RoutineSchedule } from "@werft-ai/contracts";

/**
 * A routine draft's card as its row keeps it. `thread_ts`: the thread its
 * runs go on in, else null for a new notice each run; `next_run_at`, and
 * the agent's routines on and runs within a day with this one, are as the
 * server counted them when the card was written; `sources`, the places a
 * look-around watches by the names it had then, are absent for a task.
 */
export type SurfaceRoutineProposalCard = {
  id: string;
  name: string;
  instructions: string;
  schedule: RoutineSchedule;
  time_zone: string;
  next_run_at: string;
  thread_ts: string | null;
  on_count: number;
  runs_within_day: number;
  run_token_max: number | null;
  sources?:
    | (
        | { kind: "code" | "issues" | "ci" | "connector"; name: string }
        | { kind: "past_tasks" }
      )[]
    | undefined;
  /** The channels a search found what the draft was written from in. */
  found_by_search?: AnswerChannelsRead;
};
