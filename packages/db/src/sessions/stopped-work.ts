import type {
  PAUSE_REASON_VALUES,
  RESPONSE_LANGUAGE_VALUES,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionResponseLanguage } from "./response-language.ts";
import { RESUME } from "./resume-control.ts";

/**
 * The admissions a session's work is stopped in: open work (decision 35)
 * that takes no input until it is resumed.
 */
type PauseReason = (typeof PAUSE_REASON_VALUES)[number];

const STOPPED = sql`('stopping', 'stopped', 'pausing', 'paused')`;

/** A status event that says the session takes input again (alias `e`). */
const leftStop = sql`e.type = 'status'
  AND e.payload->>'admission_state' IN ('active', 'resuming')`;

export type StoppedWork = {
  admission: "stopping" | "stopped" | "pausing" | "paused";
  /** Why the system paused it; null for a person's pause, and for a stop. */
  pauseReason: PauseReason | null;
  /** What a resume of it is asked against. */
  revision: number;
  /**
   * Which stop this is: the last status event that said the session takes
   * input ("0" when none did). Every resume writes one, so a session stopped
   * again is in another.
   */
  episode: string;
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
  }>(
    await db.execute(sql`
      SELECT s.admission_state, s.pause_reason, s.revision,
        CASE WHEN s.admission_state IN ${STOPPED}
          AND s.source_deleted_at IS NULL THEN (
          SELECT coalesce(max(e.id), 0)::text FROM events e
          WHERE e.session_id = s.id AND ${leftStop}) END AS episode
      FROM sessions s WHERE s.id = ${sessionId}::uuid`),
  );
  if (row === undefined || row.episode === null) return null;
  return {
    admission: row.admission_state,
    pauseReason: row.pause_reason,
    revision: row.revision,
    episode: row.episode,
    language: await sessionResponseLanguage(db, sessionId),
  };
}

/**
 * The stops (`StoppedWork.episode`) a session came out of since its last
 * turn was made: a resume was asked since, and no turn followed it. None for
 * any other session. The resume is looked for first, by the owner's index
 * from the last turn on, so a session never stopped reads no events.
 */
export async function stopsSinceLastTurn(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const last = sql`(
    SELECT s.id, s.owner_id, coalesce(
      (SELECT max(t.created_at) FROM turns t WHERE t.session_id = s.id),
      s.created_at) AS at
    FROM sessions s WHERE s.id = ${sessionId}::uuid) last`;
  const resumed = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM ${last} JOIN receipts r
        ON r.owner_id = last.owner_id::text AND r.created_at > last.at
      WHERE r.operation = ${RESUME} AND r.status <> 'failed'
        AND r.target_ref->>'session_id' = last.id::text
      LIMIT 1`),
  );
  if (resumed.length === 0) return [];
  return rowsOf<{ episode: string }>(
    await db.execute(sql`
      SELECT DISTINCT coalesce((
        SELECT max(e.id) FROM events e
        WHERE e.session_id = last.id AND ${leftStop} AND e.id < stop.id
      ), 0)::text AS episode
      FROM ${last} JOIN events stop ON stop.session_id = last.id
      WHERE stop.type = 'status' AND stop.created_at > last.at
        AND stop.payload->>'admission_state' IN ${STOPPED}`),
  ).map((row) => row.episode);
}
