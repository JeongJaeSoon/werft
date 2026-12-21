import { CUT_OFF_TURN_REASONS, type OriginRef } from "@werft-ai/contracts";
import { and, desc, eq, max, ne, sql } from "drizzle-orm";
import { encodeEventCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  events,
  idempotencyKeys,
  receipts,
  sessionEventArchives,
  sessions,
  turns,
} from "../schema.ts";
import { CREATE_SESSION, SESSIONS_RESOURCE } from "./postgres-unit-of-work.ts";

/**
 * The session `createSession` made for `principal` under the idempotency
 * key `key`; null when it made none, or its receipt names none.
 */
export async function sessionMadeUnderKey(
  db: Database,
  input: { principal: string; key: string },
): Promise<string | null> {
  const [row] = await db
    .select({ result: receipts.result })
    .from(idempotencyKeys)
    .innerJoin(receipts, eq(receipts.id, idempotencyKeys.receiptId))
    .where(
      and(
        eq(idempotencyKeys.principal, input.principal),
        eq(idempotencyKeys.operation, CREATE_SESSION),
        eq(idempotencyKeys.resource, SESSIONS_RESOURCE),
        eq(idempotencyKeys.key, input.key),
      ),
    )
    .limit(1);
  const made = (row?.result as { session_id?: unknown } | null | undefined)
    ?.session_id;
  return typeof made === "string" ? made : null;
}

/**
 * The event cursor `sessionId`'s newest `count` stored events come after: the
 * row just before them; with no more rows than that, the last archived one,
 * so archived events are not read; undefined when nothing was archived.
 */
export async function newestEventsCursor(
  db: Database,
  sessionId: string,
  count: number,
): Promise<string | undefined> {
  const [before] = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.sessionId, sessionId))
    .orderBy(desc(events.id))
    .offset(count)
    .limit(1);
  if (before !== undefined) return encodeEventCursor(before.id);
  const [archived] = await db
    .select({ through: max(sessionEventArchives.throughId) })
    .from(sessionEventArchives)
    .where(eq(sessionEventArchives.sessionId, sessionId));
  return archived?.through == null
    ? undefined
    : encodeEventCursor(Number(archived.through));
}

/**
 * The turn of `sessionId` whose input came from the place `ref` names: a
 * turn whose kept reference holds all of `ref`. The reference stays the
 * surface's; it is matched whole, its fields unread here.
 */
export async function turnOfOrigin(
  db: Database,
  sessionId: string,
  ref: OriginRef,
): Promise<{ sequence: number; requesterId: string | null } | null> {
  const [row] = await db
    .select({ sequence: turns.sequence, requesterId: turns.requesterId })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId.toLowerCase()),
        sql`${turns.slackMessage} @> ${JSON.stringify(ref)}::jsonb`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The last turn of `sessionId` when it was cut off, as `last_turn_cut_off`
 * reads it (one cancelled before it ran is not the last), and the session is
 * active; null otherwise. Stopped, paused or closed work is resumed by
 * nothing that reads this.
 */
export async function lastCutOffTurn(
  db: Database,
  sessionId: string,
): Promise<{ sequence: number; reason: string } | null> {
  const [last] = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      reason: turns.terminalReason,
      admission: sessions.admissionState,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(
      and(
        eq(turns.sessionId, sessionId.toLowerCase()),
        ne(turns.status, "cancelled"),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  if (
    last === undefined ||
    last.admission !== "active" ||
    last.status !== "failed" ||
    last.reason === null ||
    !(CUT_OFF_TURN_REASONS as readonly string[]).includes(last.reason)
  ) {
    return null;
  }
  return { sequence: last.sequence, reason: last.reason };
}
