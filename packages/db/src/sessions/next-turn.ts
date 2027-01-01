import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lt,
  ne,
  sql,
} from "drizzle-orm";
import type { Database } from "../queries.ts";
import { queueMessages, sessions, turns } from "../schema.ts";
import { workLeftUnsaved } from "./cut-off-input.ts";
import { notBeforeInput } from "./status-sets.ts";
import { settleRest } from "./taken-along.ts";
import { unstartedReason } from "./unstarted-request.ts";

/**
 * The head of a session's queue, its row locked: what an attempt is handed
 * next, or holds. The caller holds the session's lock.
 */
export async function queueHead(tx: Database, sessionId: string) {
  // A turn that took along what a rest set aside may be gone since.
  await settleRest(tx, sessionId);
  const [head] = await tx
    .select({ message: queueMessages, turn: turns })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .where(
      and(
        eq(queueMessages.sessionId, sessionId),
        eq(queueMessages.kind, "message"),
      ),
    )
    .orderBy(asc(queueMessages.id))
    .limit(1)
    .for("update");
  return head;
}

/** Work whose requests a turn is told: the turns after one, through another. */
export type QuotedWork = { after: number; through: number };

/**
 * The turn an attempt takes next, before it is handed out, with its session;
 * null when nothing waits. `prepended` are the turns before it whose input it
 * may be delivered with (`cutOffRecord`): the requests no engine was given, and
 * the failed turn before those. `quoted` is the work whose requests it may be
 * told of (`workLeftUnsaved`).
 */
export async function nextTurnOf(db: Database, sessionId: string) {
  const [next] = await db
    .select({ session: sessions, turn: turns })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .innerJoin(sessions, eq(sessions.id, queueMessages.sessionId))
    .where(
      and(
        eq(queueMessages.sessionId, sessionId),
        eq(queueMessages.kind, "message"),
      ),
    )
    .orderBy(asc(queueMessages.id))
    .limit(1);
  if (next === undefined) return null;
  const unstartedFor = unstartedReason(sql.raw('"turns"'));
  const [before] = await db
    .select({ sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        lt(turns.sequence, next.turn.sequence),
        ne(turns.status, "cancelled"),
        notBeforeInput,
        isNull(unstartedFor),
      ),
    )
    .orderBy(desc(turns.sequence))
    .limit(1);
  const unstarted = await db
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, sessionId),
        lt(turns.sequence, next.turn.sequence),
        gt(turns.sequence, before?.sequence ?? 0),
        isNotNull(unstartedFor),
      ),
    );
  const prepended = [
    ...unstarted.map(({ sequence }) => sequence),
    ...(before?.status === "failed" ? [before.sequence] : []),
  ];
  const unsaved = await workLeftUnsaved(db, next.session);
  const quoted: QuotedWork | null = unsaved && {
    after: unsaved.after,
    through: unsaved.turn,
  };
  return { ...next, prepended, quoted };
}
