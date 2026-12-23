import { type Database, shortWaitUntil } from "@werft-ai/db";
import { WAITS } from "@werft-ai/platform";

/**
 * Keeps a session's idle worker beside a wait that ends soon. With waits
 * off, one armed before they were holds nothing.
 */
export const waitWorkerHold = (db: Database, waits: typeof WAITS = WAITS) =>
  waits === "off"
    ? undefined
    : (sessionId: string) => shortWaitUntil(db, sessionId);
