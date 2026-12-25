import { isConnectionLoss } from "../scheduler/connection-latch.ts";

/**
 * Whether an error met while working on one outbox row says the database is
 * away for every row: its connection lost or shut down, out of resources
 * (53xxx) or failing at its disk (58xxx), or read-only (25006). A timeout or a
 * deadlock is one statement's, so its row's.
 */
export function outboxStoreDown(error: unknown): boolean {
  if (isConnectionLoss(error)) return true;
  for (let depth = 0, at = error; depth < 5 && at; depth += 1) {
    const { code, cause } = at as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && /^(53...|58...|25006)$/.test(code)) {
      return true;
    }
    at = cause;
  }
  return false;
}
