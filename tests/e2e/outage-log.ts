/**
 * Splits the API log's EAI_AGAIN lines into the ones that count and the ones
 * that do not. Only a JSON line whose message says a host is held off at the
 * addresses it last answered with, and whose `host` field names a loop in
 * `restarted`, is not counted: the product doing what it is meant to while
 * that loop's container restarts and its name is briefly empty in Docker's
 * DNS. Any other host, a loop that did not restart, and a line without that
 * message, is a failure to resolve.
 */
export function splitUnresolved(
  lines: readonly string[],
  restarted: ReadonlySet<string>,
): {
  unresolved: string[];
  heldOff: string[];
} {
  const unresolved: string[] = [];
  const heldOff: string[] = [];
  for (const line of lines) {
    if (!line.includes("EAI_AGAIN")) continue;
    const host = heldOffHost(line);
    (host !== null && restarted.has(host) ? heldOff : unresolved).push(line);
  }
  return { unresolved, heldOff };
}

/**
 * The loops whose restart policy brought their container back: those whose
 * restart count rose from `before` to `after`. One not read again did not.
 */
export function restartedLoops(
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
): Set<string> {
  const restarted = new Set<string>();
  for (const [loop, count] of Object.entries(before)) {
    const now = after[loop];
    if (now !== undefined && now > count) restarted.add(loop);
  }
  return restarted;
}

/** The host a held-off line names; null for any other line. */
export function heldOffHost(line: string): string | null {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null) return null;
  const { message, fields } = record as { message?: unknown; fields?: unknown };
  const host =
    typeof fields === "object" && fields !== null
      ? (fields as { host?: unknown }).host
      : undefined;
  return typeof host === "string" &&
    typeof message === "string" &&
    message.includes("held off at the addresses")
    ? host
    : null;
}
