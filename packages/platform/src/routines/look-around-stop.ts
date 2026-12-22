import {
  lookAroundIgnoredStreak,
  lookAroundRunVerdict,
} from "./look-around-rules.ts";
import type { LookAroundStopStore } from "./ports/look-around-stop-store.ts";
import type { RoutineRecord, RoutineRunRecord } from "./ports/routine-store.ts";

export type LookAroundStopDeps = {
  store: LookAroundStopStore;
  /** The line a routine that paused itself leaves, as for misses. */
  paused(
    routine: RoutineRecord,
    run: RoutineRunRecord,
    cause: "ignored",
  ): Promise<void>;
  logger: { info(message: string, fields?: Record<string, unknown>): void };
};

/**
 * Pauses each look-around routine among the runs' whose runs since it last
 * came on were ignored three times in a row, and says so once under the
 * latest of them. Called with the runs whose proposals just settled.
 */
export async function stopIgnoredLookArounds(
  deps: LookAroundStopDeps,
  runIds: readonly string[],
): Promise<void> {
  const seen = new Set<string>();
  for (const runId of new Set(runIds)) {
    const standing = await deps.store.standingsOfRun(runId);
    if (standing === null || seen.has(standing.routine.id)) continue;
    seen.add(standing.routine.id);
    const verdicts = standing.runs.map((r) =>
      lookAroundRunVerdict(r.standings),
    );
    if (!lookAroundIgnoredStreak(verdicts).stop) continue;
    const routine = await deps.store.pauseIgnored(
      standing.routine.id,
      standing.resumedAt,
    );
    const last = standing.runs.at(-1)?.run;
    if (routine === null || last === undefined) continue;
    deps.logger.info("Routine paused: its look-around runs were ignored", {
      routine_id: routine.id,
      run_id: last.id,
    });
    await deps.paused(routine, last, "ignored");
  }
}
