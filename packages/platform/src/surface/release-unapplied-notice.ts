/**
 * One post in the session's thread per agent release the session could not
 * be pinned to, however many turns meet it and whatever the reason becomes.
 */
export function releaseUnappliedDedupeKey(
  workspaceId: string,
  sessionId: string,
  releaseId: string,
  sessionLinkId: string,
): string {
  return `release-unapplied:${workspaceId}:${sessionId}:${releaseId}:${sessionLinkId}`;
}
