/**
 * The one line a muted thread hears of a turn that a server shutdown cut and
 * could not save; other threads have the cut turn's own line.
 */
export const UNSAVED_DRAIN_NOTICE_KEY_PREFIX = "unsaved-drain:";

export function unsavedDrainDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${UNSAVED_DRAIN_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}

/**
 * The line a thread hears, whatever it reports, when server shutdowns kept
 * cutting a turn before any tool finished and it waits for a person.
 */
export const DRAIN_HELD_NOTICE_KEY_PREFIX = "drain-held:";

export function drainHeldDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${DRAIN_HELD_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}
