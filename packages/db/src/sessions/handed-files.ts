import type { TurnSentFile } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** Past this after its turn, a file its worker never told of will not come. */
const UNTOLD = sql`interval '10 minutes'`;

/**
 * The files the sessions' agent handed over with the answer of a completed
 * turn. One that went to a thread is here once the session has it: what became
 * of the rest is in `unsent_files`.
 */
export async function handedFilesOf(
  db: Database,
  sessionIds: readonly string[],
): Promise<(sessionId: string, turn: number) => TurnSentFile[]> {
  const rows = rowsOf<TurnSentFile & { session_id: string; sequence: number }>(
    await db.execute(sql`
      SELECT f.session_id, f.turn_sequence AS sequence,
        replace(f.id::text, '-', '') AS id,
        f.path, f.bytes::float8 AS bytes,
        CASE WHEN f.object_key IS NOT NULL THEN 'ready'
          WHEN f.kept = 'too_large' THEN 'too_large'
          WHEN f.kept IS NOT NULL
            OR t.ended_at < now() - ${UNTOLD} THEN 'missing'
          ELSE 'preparing' END AS state
      FROM session_sent_files f
      JOIN turns t ON t.session_id = f.session_id
        AND t.sequence = f.turn_sequence AND t.status = 'completed'
      WHERE f.session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])
        AND (f.link_id IS NULL OR f.object_key IS NOT NULL)
      ORDER BY f.position`),
  );
  return (sessionId, turn) =>
    rows
      .filter(
        (row) =>
          row.session_id === sessionId.toLowerCase() && row.sequence === turn,
      )
      .map(({ id, path, bytes, state }) => ({ id, path, bytes, state }));
}
