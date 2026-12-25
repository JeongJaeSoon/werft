import {
  HALTED_ADMISSION_STATES,
  type PAUSE_REASON_VALUES,
  type RESPONSE_LANGUAGE_VALUES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionResponseLanguage } from "./response-language.ts";

type PauseReason = (typeof PAUSE_REASON_VALUES)[number];

/** The number of the session's last turn (alias `s`); 0 before its first. */
const lastTurn = sql`(
  SELECT coalesce(max(t.sequence), 0) FROM turns t WHERE t.session_id = s.id)`;

export type StoppedWork = {
  admission: (typeof HALTED_ADMISSION_STATES)[number];
  /** Why the system paused it; null for a person's pause, and for a stop. */
  pauseReason: PauseReason | null;
  /** What a resume of it is asked against. */
  revision: number;
  /**
   * Which stop this is: the id of the last status event still in the table
   * that carried the admission `active` or `resuming` ("0" when none is). A
   * resume writes one, so a session stopped again is in another.
   */
  episode: string;
  /** The number of its last turn: none is made while it is stopped. */
  turns: number;
  /** The response language its release fixes; null when it follows the user. */
  language: (typeof RESPONSE_LANGUAGE_VALUES)[number] | null;
};

/**
 * The session's work when it is stopped or paused; null for any other. A
 * session stopped for a deleted source is none: nothing brings it back, and
 * its refusal of input says so itself.
 */
export async function stoppedWork(
  db: Database,
  sessionId: string,
): Promise<StoppedWork | null> {
  // The events are read only for a stopped session, in the statement that
  // read its admission: a resume in between cannot give a stop its episode.
  const [row] = rowsOf<{
    admission_state: StoppedWork["admission"];
    pause_reason: PauseReason | null;
    revision: number;
    episode: string | null;
    turns: number;
  }>(
    await db.execute(sql`
      SELECT s.admission_state, s.pause_reason, s.revision,
        ${lastTurn}::int AS turns,
        CASE WHEN s.admission_state IN (${sqlLiterals(HALTED_ADMISSION_STATES)})
          AND s.source_deleted_at IS NULL THEN (
          SELECT coalesce(max(e.id), 0)::text FROM events e
          WHERE e.session_id = s.id AND e.type = 'status'
            AND e.payload->>'admission_state' IN ('active', 'resuming')) END AS episode
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  );
  if (row === undefined || row.episode === null) return null;
  return {
    admission: row.admission_state,
    pauseReason: row.pause_reason,
    revision: row.revision,
    episode: row.episode,
    turns: row.turns,
    language: await sessionResponseLanguage(db, sessionId),
  };
}

/** The number of the session's last turn; 0 before its first, and for none. */
export async function lastTurnOf(
  db: Database,
  sessionId: string,
): Promise<number> {
  const [row] = rowsOf<{ turns: number }>(
    await db.execute(sql`
      SELECT ${lastTurn}::int AS turns
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  );
  return row?.turns ?? 0;
}
