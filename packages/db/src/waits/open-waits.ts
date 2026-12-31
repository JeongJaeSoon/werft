import { WAIT_TARGET_KIND_VALUES } from "@werft-ai/contracts";
import { waitLength } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";

// What other domains ask of the waits that are open.

/**
 * Has the agent's waits held for its budget judged now, not when the next
 * budget month starts: in the transaction that set a budget which takes the
 * agent's work again. In id order, as an emergency stop locks them.
 */
export async function recheckBudgetHeldWaits(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE agent_waits w SET next_check_at = clock_timestamp()
    FROM (SELECT id FROM agent_waits
      WHERE workspace_id = ${workspaceId}::uuid AND agent_id = ${agentId}::uuid
        AND state = 'held' AND held_reason = 'budget'
      ORDER BY id FOR UPDATE) held
    WHERE w.id = held.id`);
}

/**
 * The last end date among a session's short waits still waiting, so its
 * worker can stay for them; null when it has none.
 */
export async function shortWaitUntil(
  db: Database,
  sessionId: string,
): Promise<Date | null> {
  const short = WAIT_TARGET_KIND_VALUES.filter(
    (kind) => waitLength(kind) === "short",
  );
  const [row] = rowsOf<{ until: Date | string | null }>(
    await db.execute(sql`
      SELECT max(expires_at) AS until FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state = 'waiting'
        AND target_kind IN (${sqlLiterals(short)})`),
  );
  return row?.until ? new Date(row.until) : null;
}

/**
 * Whether session `s` has a wait open: its work goes on once the wait does,
 * so a merged pull request does not close it before. One no person asked for
 * counts only while its turn is at work, or `unaskedToo`.
 */
export const sessionHasOpenWait = (
  session: "s",
  unaskedToo = false,
): SQL<boolean> =>
  sql<boolean>`EXISTS (
    SELECT 1 FROM agent_waits w
    WHERE w.session_id = ${sql.raw(session)}.id AND w.state <> 'ended'
      AND (${unaskedToo} OR w.state = 'waking'
        OR NOT (w.follows_reviews AND w.note IS NULL))
      AND w.expires_at > now())`;
