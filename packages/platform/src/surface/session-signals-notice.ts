const DM_KEY_PREFIX = "session-signals:";

/** One direct message to each manager of the agent per window of a session. */
export function sessionSignalsDmKey(
  sessionId: string,
  userId: string,
  openedAt: Date,
): string {
  return `${DM_KEY_PREFIX}${sessionId}:${userId}:${openedAt.getTime()}`;
}

/** Whom a `sessionSignalsDmKey` is for; null for any other row's key. */
export function sessionSignalsDmReader(key: string): string | null {
  if (!key.startsWith(DM_KEY_PREFIX)) return null;
  return key.slice(DM_KEY_PREFIX.length).split(":")[1] ?? null;
}
