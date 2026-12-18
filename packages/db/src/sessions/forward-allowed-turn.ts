import type { EgressForwardMark } from "@werft-ai/platform";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { holdAttemptFence } from "./fence.ts";

/**
 * The marks on the attempt and on the turn it has open, for the egress
 * authorizer to write before it allows a call out to an address the
 * workspace allows. The attempt is marked with no turn open too: a
 * connection outlives the turn it was opened in. Every connection asks, so
 * marks already written are answered from a read; only a first allow takes
 * the fence's locks and writes.
 */
export function createPostgresEgressForwardMark(
  db: Database,
): EgressForwardMark {
  return {
    async mark({ sessionId, attemptId }) {
      const asking = and(
        eq(attempts.id, attemptId),
        eq(attempts.sessionId, sessionId),
      );
      const open = and(
        eq(turns.sessionId, sessionId),
        eq(turns.attemptId, attemptId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      );
      const [attempt] = await db
        .select({ markedAt: attempts.forwardAllowedAt })
        .from(attempts)
        .where(asking)
        .limit(1);
      const [turn] = await db
        .select({ markedAt: turns.forwardAllowedAt })
        .from(turns)
        .where(open)
        .orderBy(desc(turns.sequence))
        .limit(1);
      const attemptMarked = attempt !== undefined && attempt.markedAt !== null;
      if (attemptMarked && turn === undefined) return "no_turn";
      if (attemptMarked && turn?.markedAt != null) return "marked";
      return db.transaction(async (tx) => {
        if (!attemptMarked) {
          // The session row, then the attempt row for the write: the fence's
          // order. Taken for the write before the fence's share lock, so two
          // first allows of one attempt queue rather than each holding a
          // share lock the other's write waits on.
          await tx
            .select({ id: sessions.id })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
            .for("share");
          await tx
            .select({ id: attempts.id })
            .from(attempts)
            .where(asking)
            .for("no key update");
        }
        // An attempt that lost its session since the read marks nothing,
        // its own turn or the next attempt's.
        if ((await holdAttemptFence(tx, { sessionId, attemptId })) !== null) {
          return "stale";
        }
        // The first time stays, whichever question wrote it.
        if (!attemptMarked) {
          await tx
            .update(attempts)
            .set({
              forwardAllowedAt: sql`COALESCE(${attempts.forwardAllowedAt}, ${DB_NOW})`,
            })
            .where(asking);
        }
        const marked = await tx
          .update(turns)
          .set({
            forwardAllowedAt: sql`COALESCE(${turns.forwardAllowedAt}, ${DB_NOW})`,
          })
          .where(open)
          .returning({ id: turns.id });
        // Ended since the read, with the attempt still its session's: the
        // call is no open turn's.
        return marked.length > 0 ? "marked" : "no_turn";
      });
    },
  };
}
