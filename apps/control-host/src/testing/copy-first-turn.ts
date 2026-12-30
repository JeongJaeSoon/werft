import type { Database } from "@werft-ai/db";
import { settleSession } from "@werft-ai/db/testing/sessions";
import { sql } from "drizzle-orm";

/** A copy of the session's first turn as turn `sequence`, still running. */
export async function copyFirstTurn(
  db: Database,
  sessionId: string,
  sequence: number,
) {
  const { rows: columns } = (await db.execute(
    sql`SELECT column_name FROM information_schema.columns
        WHERE table_name = 'turns'
          AND column_name NOT IN ('id', 'sequence', 'attempt_id', 'status', 'ended_at')
        ORDER BY ordinal_position`,
  )) as unknown as { rows: { column_name: string }[] };
  const copied = columns.map(({ column_name }) => `"${column_name}"`);
  await db.execute(
    sql.raw(`INSERT INTO turns (sequence, status, ${copied.join(", ")})
      SELECT ${sequence}, 'running', ${copied.map((column) => `t.${column}`).join(", ")}
      FROM turns t WHERE t.session_id = '${sessionId}' AND t.sequence = 1`),
  );
  await settleSession(db, sessionId);
}
