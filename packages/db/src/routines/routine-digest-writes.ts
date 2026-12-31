import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** The agent's digests are up to `end`; a later time already there stays. */
export async function routineDigestHandled(
  db: Database,
  agentId: string,
  end: Date,
): Promise<void> {
  await db.execute(sql`
    UPDATE agent_routine_digests
    SET handled_at = ${end.toISOString()}::timestamptz
    WHERE agent_id = ${agentId}::uuid
      AND handled_at < ${end.toISOString()}::timestamptz`);
}

/**
 * Takes the run's one continuation for the person; false when someone else
 * has it. The same person takes it again: their message is keyed by the run.
 */
export async function takeRoutineContinue(
  db: Database,
  runId: string,
  userId: string,
): Promise<boolean> {
  const taken = rowsOf(
    await db.execute(sql`
      UPDATE routine_runs SET continued_by_user_id = ${userId}::uuid,
        continued_at = coalesce(continued_at, now())
      WHERE id = ${runId}::uuid AND (continued_at IS NULL
        OR continued_by_user_id = ${userId}::uuid)
      RETURNING id`),
  );
  return taken.length > 0;
}

/** Gives it back: the session took no message of theirs. */
export async function leaveRoutineContinue(
  db: Database,
  runId: string,
  userId: string,
): Promise<void> {
  await db.execute(sql`
    UPDATE routine_runs SET continued_by_user_id = NULL, continued_at = NULL
    WHERE id = ${runId}::uuid AND continued_by_user_id = ${userId}::uuid`);
}
