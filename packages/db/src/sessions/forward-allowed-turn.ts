import type { EgressForwardMark } from "@werft-ai/platform";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { OPEN_TURN_STATUSES } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { holdAttemptFence } from "./fence.ts";

/**
 * The mark on the turn an attempt has open, for the egress authorizer to
 * write before it allows a call out to an address the workspace allows.
 * Every connection asks, so a turn already marked is answered from a read;
 * only a turn's first allow takes the fence's locks and writes.
 */
export function createPostgresEgressForwardMark(
  db: Database,
): EgressForwardMark {
  return {
    async mark({ sessionId, attemptId }) {
      const open = and(
        eq(turns.sessionId, sessionId),
        eq(turns.attemptId, attemptId),
        inArray(turns.status, OPEN_TURN_STATUSES),
      );
      const [turn] = await db
        .select({ markedAt: turns.forwardAllowedAt })
        .from(turns)
        .where(open)
        .orderBy(desc(turns.sequence))
        .limit(1);
      if (turn === undefined) return "no_turn";
      if (turn.markedAt !== null) return "marked";
      return db.transaction(async (tx) => {
        // The session and attempt rows, in a fence's order: an attempt that
        // lost its session since the read marks no turn, its own or the
        // next attempt's.
        if ((await holdAttemptFence(tx, { sessionId, attemptId })) !== null) {
          return "stale";
        }
        // The first time stays, whichever question wrote it.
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
