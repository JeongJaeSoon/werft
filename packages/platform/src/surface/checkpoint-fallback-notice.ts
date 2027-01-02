/**
 * One post in the session's thread per fallback: another attempt that falls
 * back from the same checkpoint to the same earlier one tells nothing new.
 */
export function checkpointFallbackDedupeKey(
  workspaceId: string,
  sessionId: string,
  pointerRevision: number,
  restoredRevision: number,
  sessionLinkId: string,
): string {
  return `checkpoint-fallback:${workspaceId}:${sessionId}:${pointerRevision}:${restoredRevision}:${sessionLinkId}`;
}
