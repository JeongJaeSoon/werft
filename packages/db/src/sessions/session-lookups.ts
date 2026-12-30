import {
  CUT_OFF_TURN_REASONS,
  type OriginRef,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { and, asc, desc, eq, inArray, max, ne, sql } from "drizzle-orm";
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
import { cutTurnRuns } from "./cut-turn-retry.ts";
import {
  APPEND_MESSAGE,
  CREATE_SESSION,
  SESSIONS_RESOURCE,
} from "./postgres-unit-of-work.ts";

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
 * The turn a message appended to the session for `principal` under the
 * idempotency key `key` became; null when none was.
 */
export async function turnAskedUnderKey(
  db: Database,
  input: { principal: string; sessionId: string; key: string },
): Promise<string | null> {
  const [row] = await db
    .select({ target: receipts.targetRef })
    .from(idempotencyKeys)
    .innerJoin(receipts, eq(receipts.id, idempotencyKeys.receiptId))
    .where(
      and(
        eq(idempotencyKeys.principal, input.principal),
        eq(idempotencyKeys.operation, APPEND_MESSAGE),
        eq(idempotencyKeys.resource, input.sessionId.toLowerCase()),
        eq(idempotencyKeys.key, input.key),
      ),
    )
    .limit(1);
  const asked = (row?.target as { turn_id?: unknown } | null | undefined)
    ?.turn_id;
  return typeof asked === "string" ? asked : null;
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
 * The last turn of `sessionId` when it failed cut off, and the session is
 * active (one cancelled before it ran is not the last); null otherwise, a
 * turn held after repeated shutdowns included, which no continue takes. Stopped, paused or closed work is resumed by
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

/**
 * What a status of `sessionId` reads of its turns besides its detail. `on`:
 * the turn it is on, the newest one past queued and not ended, else the
 * oldest queued; when it started, and which run of its input it is, the
 * platform's own runs again of a cut-off turn counted (1 for any other).
 * `lastEndedAt`: when its last ended turn ended. `lastInterrupted`: whether
 * its last turn is `interrupted`, which in a cut-off session is one held
 * after repeated shutdowns.
 */
export async function turnsForStatus(
  db: Database,
  sessionId: string,
): Promise<{
  on: { startedAt: Date | null; run: number } | null;
  lastEndedAt: Date | null;
  lastInterrupted: boolean;
}> {
  const id = sessionId.toLowerCase();
  const open = await db
    .select({
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      status: turns.status,
      startedAt: turns.startedAt,
      prependedTurn: turns.prependedTurn,
      prependSkipReason: turns.prependSkipReason,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, id),
        inArray(turns.status, [...UNFINISHED_TURN_STATUSES]),
      ),
    )
    .orderBy(asc(turns.sequence));
  const on =
    open.filter((turn) => turn.status !== "queued").at(-1) ??
    open.find((turn) => turn.status === "queued");
  const [ended] = await db
    .select({ at: max(turns.endedAt) })
    .from(turns)
    .where(and(eq(turns.sessionId, id), ne(turns.status, "cancelled")));
  const [last] = await db
    .select({ status: turns.status })
    .from(turns)
    .where(and(eq(turns.sessionId, id), ne(turns.status, "cancelled")))
    .orderBy(desc(turns.sequence))
    .limit(1);
  return {
    on:
      on === undefined
        ? null
        : { startedAt: on.startedAt, run: await cutTurnRuns(db, on) },
    lastEndedAt: ended?.at ?? null,
    lastInterrupted: last?.status === "interrupted",
  };
}
