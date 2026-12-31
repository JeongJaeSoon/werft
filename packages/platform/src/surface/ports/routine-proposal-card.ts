import type { AnswerChannelsRead, RoutineSchedule } from "@werft-ai/contracts";

/**
 * The GitHub App lacks these permissions, by GitHub's own names, or the
 * agent's settings do not let it read CI.
 */
export type RoutineDraftUnread = "turned_off" | { lacks: string[] };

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
  /**
   * No guest is to know of the routine. Where anyone but members may read the
   * card it says only that there is one, and a member opens the draft from it.
   */
  members_only?: true;
  /** Put on as it is sent where members alone read it; never stored. */
  says_why?: true;
  sources?:
    | (
        | {
            kind: "code" | "issues" | "ci" | "connector";
            name: string;
            /**
             * Why the agent could not read it as the draft was made. That it
             * could not is said of it to members alone.
             */
            unread?: RoutineDraftUnread | undefined;
          }
        | { kind: "past_tasks" }
      )[]
    | undefined;
  /**
   * The channels it was asked to watch, none of which it watches yet: `here`
   * is the card's own, and any other has the name the person wrote, or an
   * empty one where they gave only its id.
   */
  asked_channels?: ({ here: "public" | "private" } | { name: string })[];
  /** The channels a search found what the draft was written from in. */
  found_by_search?: AnswerChannelsRead;
};
