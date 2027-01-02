/** One post in the session's thread per wait, known by when it began. */
export function workerOutdatedDedupeKey(
  workspaceId: string,
  sessionId: string,
  since: Date,
  sessionLinkId: string,
): string {
  return `worker-outdated:${workspaceId}:${sessionId}:${since.getTime()}:${sessionLinkId}`;
}
