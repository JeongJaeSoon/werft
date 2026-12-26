import type { RefusedCall } from "@werft-ai/contracts";
import { ALLOW_WITHDRAWN } from "@werft-ai/platform";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, turnContinuations, turns } from "../schema.ts";
import { personWaitsOnTurn } from "./queue-keys.ts";

/**
 * Whether the turn (`turns`) takes up an earlier one's message with nobody
 * asking for it in the turn itself: it carries a park on, or is the platform's
 * own retry or the rerun an earlier release's start_fresh made, which the
 * old turn names. It keeps the person flags of the turn it takes up.
 */
export const takesUpEarlierMessage = () => sql<boolean>`(
  ${turns.prependSkipReason} IS NOT DISTINCT FROM 'retry'
  OR EXISTS (SELECT 1 FROM ${turnContinuations} c WHERE c.turn_id = ${turns.id})
  OR EXISTS (SELECT 1 FROM ${turns} rerun_of
    WHERE rerun_of.session_id = ${turns.sessionId}
      AND rerun_of.result_json #>> '{operator_decision,rerun_turn}'
        = ${turns.sequence}::text))`;

const startedByNewMessage = () =>
  and(
    personWaitsOnTurn,
    sql`NOT ${takesUpEarlierMessage()}`,
    // A person's [Continue] goes on with an earlier message too.
    sql`${turns.prependSkipReason} IS DISTINCT FROM 'continuation'`,
  );

/**
 * The calls auto mode refused that a person denied, nobody answered in time,
 * or someone allowed whom the policy no longer lets approve, for a turn just
 * handed to its worker: those of every turn since the last one a person's new
 * message started, that one included, those of an earlier turn that were
 * refused only after it was handed over, and those of the parked turns this
 * one carries on, however many parks back. They stand under whatever
 * permission policy it runs. Undefined when there are none.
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
        startedByNewMessage(),
      ),
    )
    .orderBy(desc(turns.deliveryStartedAt))
    .limit(1);
  const denied = sql`${pendingRequests.answer} ->> 'decision' = 'deny'`;
  const withdrawn = eq(pendingRequests.settledReason, ALLOW_WITHDRAWN);
  // When it was refused. No column says when an allow was withdrawn, only
  // that it was before the request settled: read as then, or as just now, the
  // refusal may stand for one message too many and never one too few.
  const refusedAt = sql`COALESCE(CASE
    WHEN ${withdrawn} THEN ${pendingRequests.settledAt}
    WHEN ${denied} THEN ${pendingRequests.answeredAt}
    ELSE ${pendingRequests.expiresAt} END, 'infinity')`;
  const rows = await tx
    .select({
      input_hash: pendingRequests.inputHash,
      denied: sql<boolean>`COALESCE(bool_or(${denied}), false)`,
      withdrawn: sql<boolean>`COALESCE(bool_or(${withdrawn}), false)`,
    })
    .from(pendingRequests)
    .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
    .where(
      and(
        eq(pendingRequests.sessionId, turn.sessionId),
        sql`${pendingRequests.payload} ->> 'classifier' IS NOT NULL`,
        or(
          denied,
          withdrawn,
          // An answer given after the expiry takes the outcome off again.
          eq(pendingRequests.settledOutcome, "expired"),
          // Past its time, which its worker has not reported yet, or by when
          // what it waited for was called off.
          and(
            isNull(pendingRequests.answer),
            lte(
              pendingRequests.expiresAt,
              sql`COALESCE(${pendingRequests.settledAt}, ${DB_NOW})`,
            ),
          ),
        ),
        asked?.at == null
          ? undefined
          : or(
              gte(turns.deliveryStartedAt, asked.at),
              gte(refusedAt, sql.param(asked.at, turns.deliveryStartedAt)),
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
        outcome: row.denied
          ? ("denied" as const)
          : row.withdrawn
            ? ("withdrawn" as const)
            : ("expired" as const),
      }));
}
