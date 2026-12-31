import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// A deleted agent's routines end with it: no time of theirs comes again, so
// none is counted as on and none leaves a skipped run behind.

const openOf = (agentId: string) =>
  sql`agent_id = ${agentId}::uuid AND state IN ('on', 'paused')`;

/**
 * The agent's routines that may still run, held before its sessions and its
 * row, as a routine's run and a person's change of one take them.
 */
export async function lockRoutinesOfAgent(
  tx: Database,
  agentId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT id FROM routines WHERE ${openOf(agentId)} ORDER BY id FOR UPDATE`,
  );
  await tx.execute(
    sql`SELECT id FROM person_routines WHERE ${openOf(agentId)} ORDER BY id FOR UPDATE`,
  );
}

/**
 * Ends them, under the agent's row: one being made waits for that row
 * (`insertRoutine`), so none is missed. A run still open is left to the pass
 * that ends runs. Answers which.
 */
export async function endRoutinesOfAgent(
  tx: Database,
  agentId: string,
): Promise<string[]> {
  // Those people set with the assistant are not named to who deleted it.
  await tx.execute(sql`
    UPDATE person_routines SET state = 'ended', paused_reason = NULL,
      next_run_at = NULL
    WHERE ${openOf(agentId)}`);
  return rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE routines SET state = 'ended', paused_reason = NULL,
        next_run_at = NULL
      WHERE ${openOf(agentId)}
      RETURNING id`),
  ).map((row) => row.id);
}
