import { randomUUID } from "node:crypto";
import type { SessionControl } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { CLOSING_ADMISSION_STATES } from "./status-sets.ts";

// A session that moves between the read and the terminate is read again.
const REVISION_ATTEMPTS = 3;

/**
 * Ends a session as the system, by the owner's terminate: what it holds
 * queued is cancelled, and one waiting on a recovery decision is closed. One
 * `where` does not hold for, or ended already, is left alone.
 */
export async function terminateAsSystem(
  db: Database,
  controls: Pick<SessionControl, "terminateAtomic">,
  sessionId: string,
  { reason, where }: { reason: string; where: SQL },
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const [row] = rowsOf<{ owner_id: string; revision: number }>(
      await db.execute(sql`
        SELECT owner_id, revision FROM sessions
        WHERE id = ${sessionId}::uuid AND ${where}
          AND admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})`),
    );
    if (!row) return;
    const { outcome } = await controls.terminateAtomic({
      principal: { ownerId: row.owner_id },
      sessionId,
      idempotencyKey: randomUUID(),
      payloadHash: reason,
      expectedRevision: row.revision,
      reason,
      now: new Date(),
    });
    if (outcome === "accepted") return;
    if (outcome !== "revision_conflict" || attempt >= REVISION_ATTEMPTS) {
      throw new Error(`Session ${sessionId} not ended: ${outcome}`);
    }
  }
}

/** Ends a session that does work its giver's stop ended. */
export const endHandedSession = (
  db: Database,
  controls: Pick<SessionControl, "terminateAtomic">,
  sessionId: string,
): Promise<void> =>
  terminateAsSystem(db, controls, sessionId, {
    reason: "giver_stopped",
    where: sql`handed_by_agent_id IS NOT NULL`,
  });

/**
 * Ends the session of a run in a talk its routine's person may write in no
 * more. One a person asked something in since is theirs and goes on.
 */
export const endWriterGoneSession = (
  db: Database,
  controls: Pick<SessionControl, "terminateAtomic">,
  sessionId: string,
): Promise<void> =>
  terminateAsSystem(db, controls, sessionId, {
    reason: "writer_gone",
    where: sql`NOT EXISTS (SELECT 1 FROM turns t
      WHERE t.session_id = sessions.id
        AND t.requester_kind IS DISTINCT FROM 'routine')`,
  });
