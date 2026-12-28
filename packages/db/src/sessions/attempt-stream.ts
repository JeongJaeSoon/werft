import type { WorkerFence } from "@werft-ai/platform";
import { and, desc, eq, isNotNull, lt, max, ne, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { events, turns } from "../schema.ts";

function ownEvents(fence: WorkerFence) {
  return and(
    eq(events.sessionId, fence.sessionId),
    eq(events.attemptId, fence.attemptId),
  );
}

// How far the attempt's own sequences run from 1 without a hole, as one SQL
// value: whoever asks sends it in one statement, since each round trip here
// is made under the session row lock. A stream that does not start at 1 has
// nothing durable, and the CASE keeps its successors from being computed at
// all, as the two separate queries this replaced did.
function durableThrough(tx: Database, fence: WorkerFence) {
  const own = ownEvents(fence);
  const first = tx
    .select({ sequence: sql`min(${events.sourceSequence})` })
    .from(events)
    .where(own);
  const end = tx
    .select({ sequence: sql`min(${events.sourceSequence})` })
    .from(events)
    .where(
      and(
        own,
        sql`NOT EXISTS (
          SELECT 1 FROM ${events} next
          WHERE next.session_id = ${fence.sessionId}
            AND next.attempt_id = ${fence.attemptId}
            AND next.source_sequence = ${events.sourceSequence} + 1
        )`,
      ),
    );
  return sql<number | null>`CASE WHEN (${first}) = 1 THEN (${end}) END`;
}

/** Of an answer that comes in pieces, how many are read back to join on. */
const PIECES_BEFORE = 8;

/**
 * The attempt's events stored right before `sequence`, oldest first and
 * without a hole. Read outside the append's transaction: a stored event no
 * longer changes, and one still missing makes the append a gap.
 */
export async function eventsBefore(
  db: Database,
  fence: WorkerFence,
  sequence: number,
): Promise<{ event: string; data: unknown }[]> {
  const rows = await db
    .select({
      event: events.type,
      data: events.payload,
      sequence: events.sourceSequence,
    })
    .from(events)
    .where(and(ownEvents(fence), lt(events.sourceSequence, sequence)))
    .orderBy(desc(events.sourceSequence))
    .limit(PIECES_BEFORE);
  const hole = rows.findIndex((row, at) => row.sequence !== sequence - 1 - at);
  return rows
    .slice(0, hole === -1 ? rows.length : hole)
    .map(({ event, data }) => ({ event, data }))
    .reverse();
}

/**
 * What the engine said on the turn. The control plane's rows carry no source
 * sequence, and the worker's own `status` rows (an interrupt it took) are not
 * the engine's.
 */
export async function turnWroteEvents(tx: Database, turnRowId: number) {
  const [row] = await tx
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.turnId, turnRowId),
        isNotNull(events.sourceSequence),
        ne(events.type, "status"),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The turn an event for no turn belongs to: the last this attempt ended,
 * while it has none open. Never another attempt's turn: an attempt that has
 * ended none of its own leaves its events on no turn, as before.
 */
export async function turnEndedLastBy(
  tx: Database,
  fence: WorkerFence,
): Promise<number | null> {
  const [last] = await tx
    .select({ id: turns.id, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, fence.sessionId),
        eq(turns.attemptId, fence.attemptId),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (last === undefined || OPEN_TURN_STATUSES.includes(last.status)) {
    return null;
  }
  return last.id;
}

export async function contiguousThrough(
  tx: Database,
  fence: WorkerFence,
): Promise<number> {
  const [row] = await tx
    .select({ through: durableThrough(tx, fence) })
    .from(sql`(SELECT 1) AS one`);
  return row?.through ?? 0;
}

// What an append answers with: how far the attempt's sequences run without a
// hole, and its newest event id.
export async function attemptStream(
  tx: Database,
  fence: WorkerFence,
): Promise<{ through: number; latestId: number }> {
  const latest = tx
    .select({ id: max(events.id) })
    .from(events)
    .where(ownEvents(fence));
  const [row] = await tx
    .select({
      through: durableThrough(tx, fence),
      // The driver hands a raw bigint back as text; the column's own mapping
      // makes it the number a cursor is built from.
      latestId: sql<number | null>`(${latest})`.mapWith(events.id),
    })
    .from(sql`(SELECT 1) AS one`);
  return { through: row?.through ?? 0, latestId: row?.latestId ?? 0 };
}
