/**
 * One direct message to a manager of the agent per run of lowered launches:
 * `anchor` is the last plan the agent launched at the highest level, or
 * "none" when it never did. A session, or several, launched lowered after the
 * same anchor tell the person once; the highest level coming back and going
 * again moves the anchor, and tells them again.
 */
export function isolationLoweredDmKey(
  agentId: string,
  userId: string,
  anchor: string,
): string {
  return `isolation-lowered:${agentId}:${userId}:${anchor}`;
}
