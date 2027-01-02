import {
  type EnvironmentRun,
  environmentStopped,
  SAME_SHAPE_FAILURES_TO_STOP,
} from "./environment-rule.ts";

// The delivery history survives event archival. A later edit can restart
// commands, but it does not earn the same repository a second notice.
export function firstRepositoryStop(runs: readonly EnvironmentRun[]) {
  const stoppedAt = (end: number) => {
    const run = runs[end - 1];
    return (
      !!run &&
      environmentStopped(
        runs.slice(end - SAME_SHAPE_FAILURES_TO_STOP, end),
        run.environmentHash,
      )
    );
  };
  if (runs.length < SAME_SHAPE_FAILURES_TO_STOP || !stoppedAt(runs.length))
    return false;
  for (let end = SAME_SHAPE_FAILURES_TO_STOP; end < runs.length; end++) {
    if (stoppedAt(end)) return false;
  }
  return true;
}
