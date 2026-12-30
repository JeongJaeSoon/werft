import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type {
  SessionCloseParticipation,
  ThreadScope,
} from "../sessions/close-participation.ts";
import { turnClock } from "../sessions/task-close.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * When a session was last used, on the one clock a task's time rules read,
 * through its threads of `threads`; null for no such session.
 */
export async function lastUsedAt(
  tx: Database,
  sessionId: string,
  close: SessionCloseParticipation,
  threads: ThreadScope,
): Promise<Date | null> {
  const [row] = rowsOf<{ at: Date | string }>(
    await tx.execute(sql`
      SELECT a.at FROM ${sessions} s ${turnClock(close, threads)}
      WHERE s.id = ${sessionId}::uuid`),
  );
  return row === undefined ? null : new Date(row.at);
}
