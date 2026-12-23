import type { RefusedCall } from "@werft-ai/contracts";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, turnContinuations, turns } from "../schema.ts";
import { personWaitsOnTurn } from "./queue-keys.ts";

// A turn that carries another on, and the platform's own retry, keep that
// turn's person flags, but nobody asked anything new with them.
const startedByNewMessage = (tx: Database) =>
  and(
    personWaitsOnTurn,
    or(
      isNull(turns.prependSkipReason),
      notInArray(turns.prependSkipReason, ["continuation", "retry"]),
    ),
    notExists(
      tx
        .select({ one: sql`1` })
        .from(turnContinuations)
        .where(eq(turnContinuations.turnId, turns.id)),
    ),
  );

/**
 * The calls auto mode refused that a person denied, or nobody answered in
 * time, for a turn just handed to its worker: those of every turn since the
 * last one a person's new message started, that one included, and those of
 * the parked turns this one carries on, however many parks back. They stand
 * under whatever permission policy it runs. Undefined when there are none.
 *
 * Read by when turns were handed over: one that carries a park on goes ahead
 * of messages queued before it.
 */
export async function standingRefusals(
  tx: Database,
  turn: { id: number; sessionId: string },
): Promise<RefusedCall[] | undefined> {
  const [asked] = await tx
    .select({ at: turns.deliveryStartedAt })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        isNotNull(turns.deliveryStartedAt),
        startedByNewMessage(tx),
      ),
    )
    .orderBy(desc(turns.deliveryStartedAt))
    .limit(1);
  const denied = sql`${pendingRequests.answer} ->> 'decision' = 'deny'`;
  const rows = await tx
    .select({
      input_hash: pendingRequests.inputHash,
      denied: sql<boolean>`COALESCE(bool_or(${denied}), false)`,
    })
    .from(pendingRequests)
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, turn.sessionId),
        sql`${pendingRequests.payload} ->> 'classifier' IS NOT NULL`,
        or(
          denied,
          // An answer given after the expiry takes the outcome off again.
          eq(pendingRequests.settledOutcome, "expired"),
          // Past its time, which its worker has not reported yet.
          and(
            isNull(pendingRequests.answer),
            isNull(pendingRequests.settledOutcome),
            lte(pendingRequests.expiresAt, DB_NOW),
          ),
        ),
        asked?.at == null
          ? undefined
          : or(
              gte(turns.deliveryStartedAt, asked.at),
              sql`${turns.id} IN (
                WITH RECURSIVE carried(turn_id) AS (
                  SELECT parked_turn_id FROM turn_continuations WHERE turn_id = ${turn.id}
                  UNION
                  SELECT c.parked_turn_id FROM turn_continuations c
                    JOIN carried ON c.turn_id = carried.turn_id
                )
                SELECT turn_id FROM carried
              )`,
            ),
      ),
    )
    .groupBy(pendingRequests.inputHash)
    .orderBy(asc(pendingRequests.inputHash));
  return rows.length === 0
    ? undefined
    : rows.map((row) => ({
        input_hash: row.input_hash,
        outcome: row.denied ? ("denied" as const) : ("expired" as const),
      }));
}
