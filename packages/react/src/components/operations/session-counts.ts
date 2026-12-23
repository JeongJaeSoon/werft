import {
  type CountSessionsResponse,
  SESSION_COUNT_EXACT_UP_TO,
  type SessionStatus,
} from "@werft-ai/contracts";

/** A count past SESSION_COUNT_EXACT_UP_TO, written the same in every language. */
export const SESSION_COUNT_MORE = `${SESSION_COUNT_EXACT_UP_TO.toLocaleString("en-US")}+`;

/**
 * A viewer's count of a status that piles up (GET /v1/sessions/counts stops
 * those one past SESSION_COUNT_EXACT_UP_TO) as it is shown.
 */
export function piledCountText(count: number): number | string {
  return count > SESSION_COUNT_EXACT_UP_TO ? SESSION_COUNT_MORE : count;
}

/** GET /v1/sessions/counts `counts` as figures: null past what it counts. */
export function viewerSessionCounts(
  counts: CountSessionsResponse["counts"],
): Record<SessionStatus, number | null> {
  const piled = (count: number) =>
    count > SESSION_COUNT_EXACT_UP_TO ? null : count;
  return {
    queued: counts.queued,
    running: counts.running,
    needs_input: counts.needs_input,
    idle: piled(counts.idle),
    failed: piled(counts.failed),
    stopped: piled(counts.stopped),
  };
}
