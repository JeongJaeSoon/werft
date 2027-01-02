import { AFTER_TURN_FIELD } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { EXECUTION_REVOKED } from "./execution-revocation.ts";
import { LOST_TURN_REASONS, stopAskedOf } from "./session-rest.ts";
import {
  finalAnswers,
  isToolCall,
  JS_WHITESPACE,
  readField,
} from "./turn-projections.ts";

/**
 * Whether the engine gave the last answer of turn `turn`, an alias of `turns`,
 * and ended it well, and only then the platform lost the turn's worker or its
 * save: its work is not saved, and its answer stands. Read from the turn's
 * stored events alone, so a turn whose end is not among them is as any other
 * that was cut off. Not where somebody asked for the turn to stop, nor where
 * its session was emergency-stopped before it ended, lifted since or not, nor
 * where the platform has it run again: that run answers.
 *
 * A function: these modules import each other, so none may read another's
 * value as it loads.
 */
export const answeredUnsaved = (turn: SQL) => {
  const [said, end, stop, again] = [
    sql.raw("said"),
    sql.raw("fin"),
    sql.raw("stop"),
    sql.raw("again"),
  ];
  // Neither a subagent's words nor what the engine said after the turn.
  const ofTurn = (e: SQL) => sql`${e}.session_id = ${turn}.session_id
      AND ${e}.attempt_id = ${turn}.attempt_id AND ${e}.turn_id = ${turn}.id
      AND ${e}.neutral ->> ${AFTER_TURN_FIELD} IS NULL`;
  const ending = sql`coalesce(${end}.payload -> 'turn', ${end}.neutral -> 'turn')`;
  return sql<boolean>`(CASE WHEN ${turn}.status = 'failed'
      AND ${turn}.terminal_reason IN (${sqlLiterals(LOST_TURN_REASONS)})
    THEN coalesce((
        SELECT NOT ${isToolCall(said)} AND EXISTS (
          SELECT 1 FROM events ${end}
          WHERE ${ofTurn(end)} AND ${end}.type = 'result'
            AND ${end}.source_sequence > ${said}.source_sequence
            AND ${ending} ->> 'outcome' = 'success'
            AND ${ending} -> 'is_error' = 'false'::jsonb)
        FROM events ${said}
        WHERE ${ofTurn(said)} AND ${said}.type IN ('assistant', 'tool_use')
          AND ${said}.payload ->> 'parent_tool_use_id' IS NULL
          AND (${isToolCall(said)} OR
            btrim(${readField(said, "text")} #>> '{}', ${JS_WHITESPACE}) <> '')
        ORDER BY ${said}.source_sequence DESC LIMIT 1), false)
      AND NOT ${stopAskedOf(turn)}
      AND NOT EXISTS (SELECT 1 FROM events ${stop}
        WHERE ${stop}.session_id = ${turn}.session_id
          AND ${stop}.turn_id = ${turn}.id AND ${stop}.type = 'system'
          AND ${stop}.payload ->> 'subtype' = ${EXECUTION_REVOKED})
      AND NOT EXISTS (SELECT 1 FROM turns ${again}
        WHERE ${again}.session_id = ${turn}.session_id
          AND ${again}.prepended_turn = ${turn}.sequence
          AND ${again}.prepend_skip_reason = 'retry')
    ELSE false END)`;
};

/** The turns of `rows` whose answer their thread gets, if it is not muted. */
export const turnsWithAnswers = (
  rows: readonly {
    turnRowId: number;
    status: string;
    attemptId: string | null;
    answeredUnsaved: boolean;
    muted: boolean;
  }[],
): number[] =>
  rows
    .filter(
      (row) =>
        (row.status === "completed" && row.attemptId !== null) ||
        (row.answeredUnsaved && !row.muted),
    )
    .map((row) => row.turnRowId);

type TurnAt = { sessionId: string; sequence: number };

async function answeredRow(tx: Database, turn: TurnAt): Promise<number | null> {
  const [row] = rowsOf<{ id: number }>(
    await tx.execute(sql`
      SELECT t.id::int AS id FROM turns t
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence} AND ${answeredUnsaved(sql.raw("t"))}`),
  );
  return row?.id ?? null;
}

/** The same of the session's turn `sequence`. */
export const turnAnsweredUnsaved = async (tx: Database, turn: TurnAt) =>
  (await answeredRow(tx, turn)) !== null;

/** What that turn answered, whole; null for any other turn. */
export async function unsavedAnswer(
  tx: Database,
  turn: TurnAt,
): Promise<string | null> {
  const id = await answeredRow(tx, turn);
  return id === null ? null : ((await finalAnswers(tx, [id])).get(id) ?? null);
}
