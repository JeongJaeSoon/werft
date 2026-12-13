/**
 * Splits the API log's EAI_AGAIN lines into the ones that count and the ones
 * that do not. Only a JSON line whose `host` field is `slack` and whose
 * message says the host is held off at the addresses it last answered with
 * is not counted: the product doing what it is meant to while the slack
 * container restarts and its name is briefly empty in Docker's DNS. Any other
 * host, and a slack line without that message, is a failure to resolve.
 */
export function splitUnresolved(lines: readonly string[]): {
  unresolved: string[];
  heldOff: string[];
} {
  const unresolved: string[] = [];
  const heldOff: string[] = [];
  for (const line of lines) {
    if (!line.includes("EAI_AGAIN")) continue;
    (isSlackHeldOff(line) ? heldOff : unresolved).push(line);
  }
  return { unresolved, heldOff };
}

function isSlackHeldOff(line: string): boolean {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return false;
  }
  if (typeof record !== "object" || record === null) return false;
  const { message, fields } = record as { message?: unknown; fields?: unknown };
  const host =
    typeof fields === "object" && fields !== null
      ? (fields as { host?: unknown }).host
      : undefined;
  return (
    host === "slack" &&
    typeof message === "string" &&
    message.includes("held off at the addresses")
  );
}
