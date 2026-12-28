import type { StandingFact } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { turns } from "../schema.ts";
import { sessionHidden } from "./hidden-session.ts";
import { type Expression, expression } from "./session-fragments.ts";

// What a session says of a notice about it that is still up, as SQL another
// domain puts in its own statement.

/** Whether `session` is closed, or hidden by the cleanup: none of it goes on. */
export const sessionOver = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions os WHERE os.id = ${session}
    AND (os.admission_state = 'closed' OR ${sessionHidden("os")}))`;

/** Whether `session` takes work now: not stopped, paused, held or closing. */
export const sessionTakesWork = (session: Expression) => sql`EXISTS (
  SELECT 1 FROM sessions gs WHERE gs.id = ${session}
    AND gs.admission_state IN ('active', 'resuming'))`;

/**
 * Whether a turn of `session` began after turn `turn`, or, where that is null,
 * after `at`. One stopped before it began carried nothing on.
 */
export const laterTurnBegan = (
  session: Expression,
  turn: Expression,
  at: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns lt WHERE lt.session_id = ${session}
    AND lt.started_at IS NOT NULL
    AND CASE WHEN ${turn} IS NULL THEN lt.started_at > ${at}
      ELSE lt.sequence > ${turn} END)`;

/**
 * Whether a turn after `turn` goes on from it, still queued or not, so that a
 * [Continue] of it makes none (`continuedTurn`).
 */
export const goneOnFrom = (
  session: Expression,
  turn: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns gt WHERE gt.session_id = ${session}
    AND gt.sequence > ${turn} AND gt.status <> 'cancelled')`;

// A turn's question about an account is over with its session, or by the next
// turn: nothing else tells of one that a turn left as it ended.
const factOfTurn = (turn: {
  session: Expression;
  sequence: Expression;
  at: Expression;
}) => {
  const over = sessionOver(turn.session);
  const later = laterTurnBegan(turn.session, turn.sequence, turn.at);
  return {
    session_over: over,
    later_turn: later,
    gone_on: goneOnFrom(turn.session, turn.sequence),
    ask_over: sql`(${over} OR ${later})`,
  } satisfies { [fact in StandingFact]?: SQL };
};

/** Which facts hold of the turn a builder statement reads, as an array. */
export const standingFactsOfTurn = sql<
  StandingFact[]
>`to_json(array_remove(ARRAY[${sql.join(
  Object.entries(
    factOfTurn({
      session: expression(sql`${turns.sessionId}`),
      sequence: expression(sql`${turns.sequence}`),
      at: expression(sql`${turns.createdAt}`),
    }),
  ).map(([fact, holds]) => sql`CASE WHEN ${holds} THEN ${fact}::text END`),
  sql`, `,
)}], NULL))`;

/** Whether a source of `session` was deleted by `at`, which stops its work. */
export const sessionSourceDeletedBy = (session: Expression, at: Expression) =>
  sql`EXISTS (
  SELECT 1 FROM sessions ds WHERE ds.id = ${session}
    AND ds.source_deleted_at <= ${at})`;

/** Whether the work of `session` was saved after `at`. */
export const sessionSavedAfter = (session: Expression, at: Expression) =>
  sql`EXISTS (
  SELECT 1 FROM sessions ss WHERE ss.id = ${session}
    AND ss.checkpoint_committed_at > ${at})`;
