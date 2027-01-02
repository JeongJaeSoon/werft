/** The outbox key of a thread's line said once per `onceKey`. */
export const threadLineDedupeKey = (onceKey: string): string =>
  `thread_notice:${onceKey}`;

/**
 * The thread line's once-key: one line a stop (`episode`) for its kind, so a
 * stop and a pause in one episode each have theirs. `held`: the line a call
 * the session's limits hold gets (stoppedWorkKeptNotice).
 */
export function stoppedWorkLineKey(
  place: { installationId: string; surfaceRef: string; sessionId: string },
  episode: string,
  kind: "stopped" | "paused" | "held",
): string {
  return `${place.installationId}:${place.surfaceRef}:stopped_work:${place.sessionId}:${episode}:${kind}`;
}
