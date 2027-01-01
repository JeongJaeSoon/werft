import {
  ROOTED_REQUESTER_METHODS,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { inParts } from "./in-parts.ts";
import type { QuotedWork } from "./next-turn.ts";
import { quotedOf } from "./quoted-work.ts";

// Which turns' input a turn holds, as it was delivered: whatever asks whose
// words are in a session asks this, of a turn that runs, has run or will.

const ROOTED = sql.join(
  [...ROOTED_REQUESTER_METHODS].map((method) => sql`${method}`),
  sql`, `,
);

/**
 * The number of the turn `t` goes on from, null when what it names is not a
 * number as a turn's is written. A number, so that turn is looked up: compared
 * as text, every turn before `t` is read for it.
 */
const CARRIED_FROM = sql`CASE
  WHEN t.requester_auth #>> '{carried_from,turn}' ~ '^(0|[1-9][0-9]{0,17})$'
  THEN (t.requester_auth #>> '{carried_from,turn}')::bigint END`;

/**
 * The turns before turn `t` of its session that it goes on from as its next
 * part: the one a limit cut, or whose request was allowed or answered.
 */
export const goesOnFrom = sql<number[]>`ARRAY(
  SELECT DISTINCT part.turn::int FROM (
    SELECT ${CARRIED_FROM} AS turn
    WHERE lower(COALESCE(t.requester_auth #>> '{carried_from,session_id}',
      t.session_id::text)) = t.session_id::text
    UNION ALL
    SELECT parked.sequence FROM turn_continuations c
    JOIN turns parked ON parked.id = c.parked_turn_id
    WHERE c.turn_id = t.id) part
  WHERE part.turn < t.sequence)`;

/**
 * The turns of the session `named` picks out, as rows of `own`, and the turns
 * whose input they carry. Three of them count a turn before: the agent's own
 * counts the last input before it that was not the agent's (`causeOfTurn`), one
 * that goes on from another (`carried_from`) counts that turn with all it was
 * delivered with, and one delivered with cut-off turns' inputs first
 * (put-first.ts) counts each of those turns, for its own input alone, one that
 * is only told of too. So does one that took along what a rest had set aside
 * (`taken_along_by`), and one told what was asked for in work that was not
 * saved (`quoted_after`, `quoted_through`; `quoted` before it is written). With
 * `again`, one of them that takes a cut-off turn up again, by a person's word or
 * by itself, counts that turn too with all it was delivered with.
 */
export function countedSequences(
  // Of an `asked` outside this, never with `quoted`, whose turns are `asked` too.
  sessionId: string | SQL,
  named: SQL,
  again: boolean,
  quoted: QuotedWork | null = null,
): SQL {
  // `delivered`: the turn counts with what it was delivered with, not for its
  // own input alone. `first`: it was cut off and handed over with the turn
  // that counts, so what it had been handed first was too; one whose input was
  // left out is only passed on the way to those. The input of one that took
  // another up again is that other's, which counts wherever it does. Each step
  // goes to a lower sequence, or to a turn that was set aside and took nothing
  // along itself, so it ends.
  return sql`${turns.sequence} IN (
    WITH RECURSIVE counted (sequence, delivered, first, counts) AS (
      SELECT own.sequence, true, false, true FROM turns own
      WHERE own.session_id = ${sessionId} AND ${named}${
        quoted === null
          ? sql``
          : sql`
      UNION
      SELECT asked.sequence, false, false, true FROM turns asked
      WHERE asked.session_id = ${sessionId}
        AND ${quotedOf(sql`${quoted.after}::int`, sql`${quoted.through}::int`)}`
      }
      UNION
      SELECT before.sequence, before.delivered, before.first, before.counts
      FROM counted
      JOIN turns t ON t.session_id = ${sessionId}
        AND t.sequence = counted.sequence
      CROSS JOIN LATERAL (${countedBefore(again)}) before
    )
    SELECT counted.sequence FROM counted WHERE counted.counts)`;
}

/** One step of `countedSequences`: the turns the row `counted` of `t` leads to. */
export const countedBefore = (again: boolean): SQL => sql`
  SELECT t.prepended_turn AS sequence,
    counted.delivered AND ${again}
      AND coalesce(t.prepend_skip_reason, '') IN ('continuation', 'retry')
      AS delivered,
    counted.delivered OR counted.first AS first,
    CASE WHEN t.prepend_skip_reason IN ('continuation', 'retry')
      THEN counted.counts AND (NOT counted.delivered OR ${again})
      ELSE coalesce(t.prepend_skip_reason, 'left_trace') = 'left_trace'
      END AS counts
  WHERE (counted.delivered OR counted.first
      OR t.prepend_skip_reason IN ('continuation', 'retry'))
    AND t.prepended_turn < t.sequence
    AND t.prepend_skip_reason
      IS DISTINCT FROM ${TURN_EMERGENCY_STOPPED_REASON}
  UNION ALL
  SELECT along.sequence, false, false, true FROM turns along
  WHERE counted.delivered AND along.session_id = t.session_id
    AND along.taken_along_by = t.sequence
  UNION ALL
  SELECT asked.sequence, false, false, true FROM turns asked
  WHERE counted.delivered AND asked.session_id = t.session_id
    AND asked.sequence < t.sequence
    AND ${quotedOf(sql`t.quoted_after`, sql`t.quoted_through`)}
  UNION ALL
  SELECT source.sequence, true, false, true FROM turns source
  WHERE counted.counts AND source.session_id = t.session_id
    AND source.sequence < t.sequence
    AND source.sequence = ${CARRIED_FROM}
    AND lower(COALESCE(
      t.requester_auth #>> '{carried_from,session_id}',
      t.session_id::text)) = t.session_id::text
  UNION ALL
  SELECT (
    SELECT asked.sequence FROM turns asked
    WHERE asked.session_id = t.session_id
      AND asked.sequence < t.sequence
      AND asked.requester_kind IS DISTINCT FROM 'agent'
    ORDER BY asked.sequence DESC LIMIT 1), true, false, true
  WHERE counted.counts AND t.requester_kind = 'agent'
    AND COALESCE(t.requester_auth->>'method', '') NOT IN (${ROOTED})`;

/**
 * The turns whose input the turns `ran` picks were given beside their own, by
 * the steps of `countedSequences`: requests no engine was given before, and
 * what a rest set aside. `ran` is rows of `session_id`, `sequence` and
 * `prepended_turn`. Most sessions have none, and read the first statement alone.
 */
export async function givenWith(db: Database, ran: SQL): Promise<number[]> {
  const given = rowsOf<{ session_id: string; sequence: number }>(
    await db.execute(sql`
      WITH ran AS (${ran})
      SELECT session_id, sequence FROM ran WHERE prepended_turn IS NOT NULL
      UNION
      SELECT ran.session_id, ran.sequence FROM ran
      JOIN turns along ON along.session_id = ran.session_id
        AND along.taken_along_by = ran.sequence`),
  );
  const found: number[] = [];
  for (const some of inParts(given)) {
    found.push(
      ...rowsOf<{ id: number | string }>(
        await db.execute(sql`
          WITH RECURSIVE counted (session_id, sequence, delivered, first,
            counts) AS (
            SELECT own.session_id, own.sequence, true, false, true
            FROM unnest(${sql.param(some.map((turn) => turn.session_id))}::uuid[],
              ${sql.param(some.map((turn) => turn.sequence))}::int[])
              AS own (session_id, sequence)
            UNION
            SELECT counted.session_id, before.sequence, before.delivered,
              before.first, before.counts
            FROM counted
            JOIN turns t ON t.session_id = counted.session_id
              AND t.sequence = counted.sequence
            CROSS JOIN LATERAL (${countedBefore(true)}) before
          )
          SELECT DISTINCT t.id FROM counted
          JOIN turns t ON t.session_id = counted.session_id
            AND t.sequence = counted.sequence
          WHERE counted.counts`),
      ).map(({ id }) => Number(id)),
    );
  }
  return found;
}
