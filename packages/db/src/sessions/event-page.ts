import { SessionServiceError } from "@werft-ai/platform";
import { and, eq, sql } from "drizzle-orm";
import { parseTurnSequence } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { events, turns } from "../schema.ts";
import { eventWithNeutralFields } from "./event-payload.ts";
import {
  type ArchivedEventCache,
  type archiveChunksAfter,
  archivedRows,
  chunkMayHoldTurn,
} from "./session-event-archives.ts";

// Exported so a test can EXPLAIN it: the work per page must stay bounded
// by `limit` however long the session history is. The byte total is the
// serialized length, not pg_column_size: TOAST compresses a repetitive
// 60 KiB document to under 1 KiB on disk, and it is the serialized form
// that this process holds.
//
// `archived` are lines of the session's archived chunks past `after`: read
// back as events rows ahead of the ones still stored, so a page reads the
// same whichever side of an archive its rows are on.
//
// `turnRowId` keeps one turn's rows only. turn_id has no index, so such a
// page walks the session's rows past `after` until it has `limit` of the
// turn's: bounded by the session, not by `limit`.
export function eventPageQuery(
  sessionId: string,
  after: number,
  limit: number,
  maxBytes: number,
  archived: readonly string[] = [],
  turnRowId?: number,
) {
  const ofTurn = (alias: "s" | "e") =>
    turnRowId === undefined
      ? sql.empty()
      : sql` AND ${sql.identifier(alias)}.turn_id = ${turnRowId}`;
  const source =
    archived.length === 0
      ? events
      : sql`(
          SELECT r.id, r.type, r.payload, r.neutral, r.turn_id, r.attempt_id,
                 r.occurred_at, r.created_at, ${sessionId}::uuid AS session_id
          FROM ${archivedRows(archived)}
          UNION ALL
          (SELECT s.id, s.type, s.payload, s.neutral, s.turn_id, s.attempt_id,
                  s.occurred_at, s.created_at, s.session_id
           FROM ${events} s
           WHERE s.session_id = ${sessionId} AND s.id > ${after}${ofTurn("s")}
           ORDER BY s.id
           LIMIT ${limit})
        )`;
  return sql`
    SELECT id, type, payload, bare, attempt_id, occurred_ms, turn_sequence,
           running_bytes, fetched
    FROM (
      SELECT c.id, c.type, c.payload, c.bare, c.attempt_id, c.turn_sequence,
             c.occurred_ms,
             sum(octet_length(c.payload::text)) OVER (ORDER BY c.id)
               AS running_bytes,
             row_number() OVER (ORDER BY c.id) AS position,
             count(*) OVER () AS fetched
      FROM (
        SELECT e.id, e.type,
               ${eventWithNeutralFields(sql`e`)} AS payload,
               e.neutral IS NULL AS bare, e.attempt_id,
               t.sequence AS turn_sequence,
               (extract(epoch FROM coalesce(e.occurred_at, e.created_at))
                 * 1000)::bigint AS occurred_ms
        FROM ${source} e
        LEFT JOIN ${turns} t ON t.id = e.turn_id
        WHERE e.session_id = ${sessionId} AND e.id > ${after}${ofTurn("e")}
        ORDER BY e.id
        LIMIT ${limit}
      ) c
    ) page
    WHERE position = 1 OR running_bytes <= ${maxBytes}
    ORDER BY id
  `;
}

export type EventPageRow = {
  id: string;
  type: string;
  payload: unknown;
  bare: boolean;
  attempt_id: string | null;
  running_bytes: string;
  occurred_ms: string;
  turn_sequence: number | null;
  fetched: string;
};

/**
 * The row id of the session's turn a page is kept to: undefined when none
 * was asked for, null when the session has no such turn.
 */
export async function pageTurnRowId(
  db: Database,
  sessionId: string,
  turnId: string | undefined,
): Promise<number | null | undefined> {
  if (turnId === undefined) return undefined;
  const sequence = parseTurnSequence(turnId);
  if (sequence === null) return null;
  const [turn] = await db
    .select({ id: turns.id })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  return turn?.id ?? null;
}

/** The lines of a page that archived chunks hold, oldest first, up to `limit`. */
export async function archivedPageLines(
  db: Database,
  sessionId: string,
  chunks: Awaited<ReturnType<typeof archiveChunksAfter>>,
  archive: () => ArchivedEventCache,
  after: number,
  limit: number,
  turnRowId: number | undefined,
): Promise<string[]> {
  const page: string[] = [];
  for (const chunk of chunks) {
    if (page.length >= limit) break;
    if (chunk.lostLine !== null) {
      if (turnRowId === undefined) page.push(chunk.lostLine);
      else if (await chunkMayHoldTurn(db, sessionId, chunk, turnRowId))
        throw new SessionServiceError(
          "BACKEND_UNAVAILABLE",
          "The file storage lost the events of this turn that were moved to it. They cannot be brought back.",
          undefined,
          { reason_code: "archived_events_lost" },
        );
      continue;
    }
    for (const { id, line } of await archive().lines(chunk)) {
      if (
        id > after &&
        page.length < limit &&
        (turnRowId === undefined ||
          Number((JSON.parse(line) as { turn_id: unknown }).turn_id) ===
            turnRowId)
      )
        page.push(line);
    }
  }
  return page;
}
