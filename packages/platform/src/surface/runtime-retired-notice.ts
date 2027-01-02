/**
 * One post in the session's thread per checkpoint: a session held again on a
 * later checkpoint tells again, the same hold seen twice does not.
 */
export function runtimeRetiredDedupeKey(
  workspaceId: string,
  sessionId: string,
  checkpointRevision: number,
  sessionLinkId: string,
): string {
  return `runtime-retired:${workspaceId}:${sessionId}:${checkpointRevision}:${sessionLinkId}`;
}
