export const UNUSED_ALLOW_NOTICE_KEY_PREFIX = "allow-unused:";

/** The line a thread hears when a turn ended without the call people allowed it. */
export function unusedAllowDedupeKey(
  workspaceId: string,
  sessionId: string,
  turnSequence: number,
  sessionLinkId: string,
): string {
  return `${UNUSED_ALLOW_NOTICE_KEY_PREFIX}${workspaceId}:${sessionId}:${turnSequence}:${sessionLinkId}`;
}
