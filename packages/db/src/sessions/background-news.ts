import {
  MCP_TOOL_PREFIX,
  WERFT_MCP_SERVER,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";
import type { SurfaceAfterTurnReply } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";
import { REFUSED_WHEN_QUIET, worksInBackground } from "./background-stop.ts";
import type { Expression, SessionAlias } from "./session-fragments.ts";
import {
  type AfterTurnResultAlias,
  afterTurnResultSays,
  isToolCall,
  lastTurnSequence,
  previousAfterTurnResult,
  readField,
} from "./turn-projections.ts";

// What an engine says of its background work between turns: which of it is
// told in a post of its own, and how the progress message stands meanwhile.

const PROGRESS_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${WERFT_PROGRESS_TOOL}`;

/** The agent asked, before after-turn result `e`, to have its words told now. */
const toldNow = (result: AfterTurnResultAlias) => {
  const e = sql.raw(result);
  const w = sql.raw("nw");
  const call = readField(w, "tool_call");
  return sql`EXISTS (
    SELECT 1 FROM events nw
    WHERE nw.session_id = ${e}.session_id
      AND nw.id > coalesce(${previousAfterTurnResult(result)}, 0)
      AND nw.id < ${e}.id
      AND nw.turn_id = ${e}.turn_id
      AND nw.attempt_id = ${e}.attempt_id
      AND (nw.neutral ->> 'after_turn') IS NOT NULL
      AND nw.type = 'tool_use'
      AND nw.payload ->> 'parent_tool_use_id' IS NULL
      AND ${isToolCall(w)}
      AND ${call} ->> 'name' = ${PROGRESS_TOOL}
      AND ${call} -> 'input' ->> 'tell_now' = 'true')`;
};

/**
 * The work after-turn result `e` left running is over, and nothing was said
 * since: the worker saved, could not for another reason, or is gone. A turn
 * asked meanwhile tells its own.
 */
const lastOfItsWork = (result: AfterTurnResultAlias) => {
  const e = sql.raw(result);
  return sql`(EXISTS (
      SELECT 1 FROM sessions es JOIN attempts ea ON ea.id = ${e}.attempt_id
      WHERE es.id = ${e}.session_id
        AND (es.execution_id IS DISTINCT FROM ea.execution_id
          OR es.checkpoint_pending_attempt_id IS DISTINCT FROM ${e}.attempt_id
          OR es.checkpoint_pending_reason IN (${sqlLiterals(REFUSED_WHEN_QUIET)})))
    AND NOT EXISTS (
      SELECT 1 FROM turns lt
      WHERE lt.session_id = ${e}.session_id AND lt.id > ${e}.turn_id)
    AND NOT EXISTS (
      SELECT 1 FROM events le
      WHERE le.session_id = ${e}.session_id AND le.type = 'result'
        AND (le.neutral ->> 'after_turn') IS NOT NULL
        AND le.id > ${e}.id AND ${afterTurnResultSays("le")}))`;
};

/**
 * How after-turn result `e` is told, or NULL while it is not: news on the way
 * goes to the progress message alone, and so does an answer the work ended
 * under, which the engine answers to yet. A worker that does not say whether
 * work was left is told as before.
 */
export const afterTurnTelling = (result: AfterTurnResultAlias) => {
  const background = sql`${sql.raw(result)}.payload -> 'background'`;
  const running = sql`coalesce(${background} ->> 'running' = 'true', false)`;
  return sql<SurfaceAfterTurnReply["telling"] | null>`(CASE
    WHEN NOT ${running}
      AND ${background} ->> 'ended_meanwhile' IS DISTINCT FROM 'true' THEN 'ended'
    WHEN ${background} ->> 'failed' = 'true' OR ${toldNow(result)}
      THEN CASE WHEN ${running} THEN 'running' ELSE 'ended' END
    WHEN ${lastOfItsWork(result)} THEN 'last' END)`;
};

/**
 * That work of `session`'s last turn runs behind it, as a mark:
 * background:<last turn>:<answers given since>, so each of them tells anew
 * when the message was last updated. Null when none does.
 */
export const backgroundMark = (session: SessionAlias, id: Expression) =>
  sql`CASE WHEN ${worksInBackground(session)} THEN 'background:' || (
      ${lastTurnSequence(id, "ct")}
    ) || ':' || (
      SELECT count(*) FROM events be
      WHERE be.session_id = ${id} AND be.type = 'result'
        AND (be.neutral ->> 'after_turn') IS NOT NULL
        AND be.turn_id = (SELECT max(bt.id) FROM turns bt WHERE bt.session_id = ${id})
    ) END`;

/**
 * That the work behind `session`'s last turn did not finish, as the mark of a
 * turn cut (endedTurnMark), or null: it was stopped by a person or for its
 * worker's seat, went with its worker, or failed at its end. `seatStopTold`
 * tests that the thread was told of such a stop of a turn.
 */
export const backgroundCutMark = (
  session: SessionAlias,
  id: Expression,
  seatStopTold: (turn: SQL) => SQL = () => sql`false`,
) => sql`(
  SELECT 'idle:' || bt.sequence || ':cut' FROM turns bt
  WHERE bt.session_id = ${id} AND bt.ended_at IS NOT NULL
    AND bt.sequence = (${lastTurnSequence(id, "mt")})
    AND (EXISTS (
        SELECT 1 FROM control_intents bi
        WHERE bi.target_turn_id = bt.id AND bi.kind = 'interrupt'
          AND bi.settled_at IS NOT NULL AND bi.issued_at >= bt.ended_at)
      OR ${seatStopTold(sql.raw("bt"))}
      OR (${session}.checkpoint_pending_reason = 'background_writer'
        AND ${session}.checkpoint_pending_attempt_id = bt.attempt_id
        AND NOT EXISTS (
          SELECT 1 FROM attempts ba
          WHERE ba.id = bt.attempt_id AND ba.execution_id = ${session}.execution_id))
      OR (
        SELECT br.payload -> 'background' ->> 'failed' = 'true' FROM events br
        WHERE br.session_id = ${id} AND br.type = 'result'
          AND (br.neutral ->> 'after_turn') IS NOT NULL
          AND br.turn_id = bt.id
        ORDER BY br.id DESC LIMIT 1)))`;
