import type { LookAroundProposalStanding } from "../look-around-rules.ts";
import type { RoutineRecord, RoutineRunRecord } from "./routine-store.ts";

/** A look-around routine that is on, and where its runs since it last came on stand. */
export type LookAroundStandings = {
  routine: RoutineRecord;
  /** When it was last turned back on; null if never. Guards `pauseIgnored`. */
  resumedAt: number | null;
  /** Its runs since then, oldest first, each with its proposals' standings. */
  runs: { run: RoutineRunRecord; standings: LookAroundProposalStanding[] }[];
};

export interface LookAroundStopStore {
  /**
   * The look-around routine a run belongs to, while it is on; null for any
   * other routine or one not on.
   */
  standingsOfRun(runId: string): Promise<LookAroundStandings | null>;
  /**
   * `on` to `paused` for `ignored`, only while it was not turned back on since
   * `resumedAt` was read; null when it had moved.
   */
  pauseIgnored(
    routineId: string,
    resumedAt: number | null,
  ): Promise<RoutineRecord | null>;
}
