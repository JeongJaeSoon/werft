import {
  ASKER_GONE_REASON,
  BACKGROUND_TASKS_STOPPED_SUBTYPE,
  MCP_TOOL_PREFIX,
  WERFT_MCP_SERVER,
  WERFT_PROGRESS_TOOL,
  WORKER_GONE_REASON,
} from "@werft-ai/contracts";
import type { SurfaceAfterTurnReply } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  backgroundWorkOf,
  REFUSED_WHEN_QUIET,
  worksInBackground,
} from "./background-stop.ts";
import { recordEvent } from "./session-events.ts";
import type { Expression, SessionAlias } from "./session-fragments.ts";
import {
  type AfterTurnResultAlias,
  afterTurnResultSays,
  isToolCall,
  lastTurnSequence,
  ownTurn,
  previousAfterTurnResult,
  readField,
} from "./turn-projections.ts";

// What an engine says of its background work between turns: which of it is
// told in a post of its own, and how the work ended. The progress message, the
// emoji on the asking message and the bell all read that end from here.

const PROGRESS_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${WERFT_PROGRESS_TOOL}`;

const result = (e: SQL) =>
  sql`${e}.type = 'result' AND (${e}.neutral ->> 'after_turn') IS NOT NULL`;

/** What after-turn result `e` says of the work: null from an older worker. */
const says = (e: SQL, what: "running" | "failed" | "ended_meanwhile") =>
  sql`(${e}.payload -> 'background' ->> ${sql.raw(`'${what}'`)})`;

/**
 * The agent asked, before after-turn result `e`, to have its words told now;
 * with `whole`, in a note none of whose steps is left, so what still runs is
 * no work anyone waits for.
 */
const toldNow = (of: AfterTurnResultAlias, whole = false) => {
  const e = sql.raw(of);
  const w = sql.raw("nw");
  const call = readField(w, "tool_call");
  const steps = sql`${call} -> 'input' -> 'steps'`;
  return sql`EXISTS (
    SELECT 1 FROM events nw
    WHERE nw.session_id = ${e}.session_id
      AND nw.id > coalesce(${previousAfterTurnResult(of)}, 0)
      AND nw.id < ${e}.id
      AND nw.turn_id = ${e}.turn_id
      AND nw.attempt_id = ${e}.attempt_id
      AND (nw.neutral ->> 'after_turn') IS NOT NULL
      AND nw.type = 'tool_use'
      AND nw.payload ->> 'parent_tool_use_id' IS NULL
      AND ${isToolCall(w)}
      AND ${call} ->> 'name' = ${PROGRESS_TOOL}
      AND ${call} -> 'input' ->> 'tell_now' = 'true'
      ${
        whole
          ? sql`AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE jsonb_typeof(${steps})
          WHEN 'array' THEN ${steps} ELSE '[]' END) step
        WHERE step ->> 'state' IS DISTINCT FROM 'done')`
          : sql``
      })`;
};

/** How result `e` is told whatever comes of the work: NULL is held. */
const atOnce = (of: AfterTurnResultAlias) => {
  const e = sql.raw(of);
  const running = sql`${says(e, "running")} IS NOT DISTINCT FROM 'true'`;
  return sql`(CASE
    WHEN NOT ${running}
      AND ${says(e, "ended_meanwhile")} IS DISTINCT FROM 'true' THEN 'ended'
    WHEN ${says(e, "failed")} = 'true' OR ${toldNow(of)}
      THEN CASE WHEN ${running} THEN 'running' ELSE 'ended' END END)`;
};

/**
 * Whether result `e`, which says something, tells the whole result: every
 * word held before it is told with it, as the agent knew none was posted.
 */
const tellsWhole = (of: AfterTurnResultAlias) =>
  sql`(coalesce(${atOnce(of)} = 'ended', false) OR ${toldNow(of, true)})`;

// What a worker says as it stops work comes right after the words before it,
// and little follows it: no more events than this are read for it.
const STOP_NOTICE_WITHIN = 200;

/**
 * Whether `x` says that its worker stopped background work: all it ran, so
 * not one that stopped only an earlier asker's and ran on.
 */
const saysStopped = (x: SQL) => sql`${x}.type = 'system'
  AND ${x}.payload ->> 'subtype' = ${BACKGROUND_TASKS_STOPPED_SUBTYPE}
  AND ${x}.payload ->> 'reason' IS DISTINCT FROM ${ASKER_GONE_REASON}`;

/**
 * Whether the work result `e` left running was over before `until` (an event
 * or a turn, by id and time), or by now: its worker stopped it, or saved,
 * which none does while any runs.
 */
const overBefore = (e: SQL, until?: { id?: SQL; at: SQL }) => sql`(EXISTS (
      SELECT 1 FROM (
        SELECT sn.id, sn.type, sn.payload, sn.created_at FROM events sn
        WHERE sn.session_id = ${e}.session_id
          AND sn.attempt_id = ${e}.attempt_id
          AND sn.source_sequence > ${e}.source_sequence
        ORDER BY sn.source_sequence LIMIT ${sql.raw(String(STOP_NOTICE_WITHIN))}) sx
      WHERE ${saysStopped(sql.raw("sx"))}
        ${until === undefined ? sql`` : until.id === undefined ? sql`AND sx.created_at < ${until.at}` : sql`AND sx.id < ${until.id}`})
    OR EXISTS (
      SELECT 1 FROM checkpoints kc
      WHERE kc.session_id = ${e}.session_id
        AND kc.committed_at > ${e}.created_at
        ${until === undefined ? sql`` : sql`AND kc.committed_at < ${until.at}`}))`;

/** The place a result is told in: not every turn of its session is answered there. */
export type ToldIn = {
  /** Whether turn `turn` is answered there. */
  answers: (turn: SQL) => SQL;
  /** Whether the answer of `lt`, answered there, was given there or is to be. */
  gives: (turn: "lt") => SQL;
};

/**
 * Whether a later turn has the words of result `e` to answer with in the same
 * place: the same engine, which holds them, was handed it before the work was
 * over, and is at it or ended it with an answer that is given there. One that
 * ended otherwise told nobody.
 */
const nextTurnTells = (of: AfterTurnResultAlias, told: ToldIn) => {
  const e = sql.raw(of);
  const w = sql.raw("aw");
  const words = sql`btrim(coalesce(${readField(w, "text")} #>> '{}', '')) <> ''`;
  return sql`EXISTS (
    SELECT 1 FROM turns lt
    WHERE lt.session_id = ${e}.session_id AND lt.id > ${e}.turn_id
      AND lt.attempt_id = ${e}.attempt_id AND ${ownTurn(sql.raw("lt"))}
      AND ${told.answers(sql.raw("lt"))}
      AND CASE lt.status
        WHEN 'running' THEN EXISTS (
          SELECT 1 FROM sessions hs JOIN attempts ha
            ON ha.execution_id = hs.execution_id
          WHERE hs.id = lt.session_id AND ha.id = lt.attempt_id)
        WHEN 'completed' THEN ${told.gives("lt")} AND coalesce((
          SELECT NOT ${isToolCall(w)} FROM events aw
          WHERE aw.session_id = lt.session_id AND aw.turn_id = lt.id
            AND aw.attempt_id = lt.attempt_id AND aw.id > ${e}.id
            AND aw.type IN ('assistant', 'tool_use')
            AND (aw.neutral ->> 'after_turn') IS NULL
            AND aw.payload ->> 'parent_tool_use_id' IS NULL
            AND (${isToolCall(w)} OR ${words})
          ORDER BY aw.id DESC LIMIT 1), false)
        ELSE false END
      AND NOT ${overBefore(e, { at: sql`coalesce(lt.started_at, lt.created_at)` })})`;
};

/** Whether the work result `e` left running is over, whatever ended it. */
const workOver = (e: SQL) => sql`(EXISTS (
      SELECT 1 FROM sessions es JOIN attempts ea ON ea.id = ${e}.attempt_id
      WHERE es.id = ${e}.session_id
        AND (es.execution_id IS DISTINCT FROM ea.execution_id
          OR es.checkpoint_pending_attempt_id IS DISTINCT FROM ${e}.attempt_id
          OR es.checkpoint_pending_reason IN (${sqlLiterals(REFUSED_WHEN_QUIET)})))
    OR ${overBefore(e)})`;

/** Whether words that came after those of `e`, held too, go in its place. */
const laterWords = (of: AfterTurnResultAlias, told: ToldIn) => {
  const e = sql.raw(of);
  return sql`EXISTS (
      SELECT 1 FROM events le
      WHERE le.session_id = ${e}.session_id AND ${result(sql.raw("le"))}
        AND le.attempt_id = ${e}.attempt_id AND le.id > ${e}.id
        AND ${afterTurnResultSays("le")}
        AND CASE WHEN le.turn_id = ${e}.turn_id
          THEN ${tellsWhole("le")} OR ${atOnce("le")} IS NULL
          ELSE ${tellsWhole("le")} AND EXISTS (
            SELECT 1 FROM turns lw
            WHERE lw.id = le.turn_id AND ${told.answers(sql.raw("lw"))}) END
        AND NOT ${overBefore(e, { id: sql`le.id`, at: sql`le.created_at` })})`;
};

/**
 * Whether the work result `e` left running, now over, was stopped before it
 * ended: no answer of its engine says that none was left.
 */
const cutShort = (e: SQL) => sql`(${says(e, "running")} = 'true'
    AND NOT EXISTS (
      SELECT 1 FROM events er
      WHERE er.session_id = ${e}.session_id AND ${result(sql.raw("er"))}
        AND er.attempt_id = ${e}.attempt_id AND er.id > ${e}.id
        AND ${says(sql.raw("er"), "running")} = 'false'
        AND NOT ${overBefore(e, { id: sql`er.id`, at: sql`er.created_at` })}))`;

/**
 * How after-turn result `e` is told, or NULL while it is not: news on the way
 * goes to the progress message alone, and so does an answer the work ended
 * under, which the engine answers to yet. The last words held are told once
 * the work is over, unless a turn that knows them tells of it in the same
 * place, `told`. A worker that does not say whether work was left is told as
 * before.
 */
export const afterTurnTelling = (of: AfterTurnResultAlias, told: ToldIn) => {
  const e = sql.raw(of);
  return sql<
    SurfaceAfterTurnReply["telling"] | null
  >`coalesce(${atOnce(of)}, CASE
    WHEN ${workOver(e)} THEN CASE
      WHEN NOT ${laterWords(of, told)} THEN CASE WHEN NOT ${nextTurnTells(of, told)}
        THEN CASE WHEN ${cutShort(e)} THEN 'stopped' ELSE 'last' END END END END)`;
};

/**
 * The results whose words a post `stopped` at `e` tells, as an array of `id`
 * and `previous`, in order: all its turn held since the whole was last told.
 * `posted` is whether result `le` has a post, which told what was held by then.
 */
export const heldWith = (of: "e", posted?: SQL) => {
  const e = sql.raw(of);
  const he = sql.raw("he");
  const told =
    posted === undefined
      ? sql`false`
      : sql`EXISTS (
          SELECT 1 FROM events le
          WHERE le.session_id = he.session_id AND ${result(sql.raw("le"))}
            AND le.turn_id = he.turn_id AND le.attempt_id = he.attempt_id
            AND le.id >= he.id AND le.id < ${e}.id
            AND ${atOnce("le")} IS NULL AND ${posted})`;
  return sql<{ id: number; previous: number | null }[]>`(
    SELECT jsonb_agg(jsonb_build_object('id', he.id,
        'previous', ${previousAfterTurnResult("he")}) ORDER BY he.id)
    FROM events he
    WHERE he.session_id = ${e}.session_id AND ${result(he)}
      AND he.turn_id = ${e}.turn_id AND he.attempt_id = ${e}.attempt_id
      AND (he.id = ${e}.id OR (he.id < ${e}.id
        AND ${afterTurnResultSays("he")} AND ${atOnce("he")} IS NULL
        AND NOT ${overBefore(he, { id: sql`${e}.id`, at: sql`${e}.created_at` })}
        AND NOT EXISTS (
          SELECT 1 FROM events le
          WHERE le.session_id = he.session_id AND ${result(sql.raw("le"))}
            AND le.attempt_id = he.attempt_id
            AND le.id > he.id AND le.id < ${e}.id
            AND ${afterTurnResultSays("le")} AND ${tellsWhole("le")})
        AND NOT ${told})))`;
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
      WHERE be.session_id = ${id} AND ${result(sql.raw("be"))}
        AND be.turn_id = (SELECT max(bt.id) FROM turns bt WHERE bt.session_id = ${id})
    ) END`;

/**
 * Turn `bt`'s worker said that it stopped work the turn left, or went with it
 * (recordBackgroundLost, whose event has no place in the worker's own order
 * and so comes first here).
 */
const stoppedByWorker = sql`EXISTS (
    SELECT 1 FROM (
      SELECT sb.turn_id, sb.type, sb.payload FROM events sb
      WHERE sb.session_id = bt.session_id AND sb.attempt_id = bt.attempt_id
      ORDER BY sb.source_sequence DESC
      LIMIT ${sql.raw(String(STOP_NOTICE_WITHIN))}) sx
    WHERE sx.turn_id = bt.id AND ${saysStopped(sql.raw("sx"))})`;

/** What the last of turn `bt`'s after-turn results says of the work. */
const saidLast = (what: "running" | "failed") => sql`(
    SELECT ${says(sql.raw("br"), what)} FROM events br
    WHERE br.session_id = bt.session_id AND ${result(sql.raw("br"))}
      AND br.turn_id = bt.id AND br.attempt_id = bt.attempt_id
    ORDER BY br.id DESC LIMIT 1)`;

/**
 * Whether what turn `bt`'s worker runs behind it is only what the agent left
 * on: its last words between turns told the whole result, and no turn since
 * changed what runs, as the engine says of each start and end.
 */
const onlyLeftOn = () => sql`coalesce((
    SELECT ${tellsWhole("br")} AND NOT EXISTS (
      SELECT 1 FROM events bc
      WHERE bc.session_id = br.session_id AND bc.id > br.id
        AND bc.attempt_id = br.attempt_id AND bc.turn_id > br.turn_id
        AND bc.type = 'system' AND (bc.neutral ->> 'after_turn') IS NULL
        AND bc.payload ->> 'subtype' = 'background_tasks_changed')
    FROM events br
    WHERE br.session_id = bt.session_id AND ${result(sql.raw("br"))}
      AND br.attempt_id = bt.attempt_id AND ${afterTurnResultSays("br")}
    ORDER BY br.id DESC LIMIT 1), false)`;

/**
 * Whether what turn `sequence` of `session` left running ended by itself, by
 * the engine's own word: a stop asked meanwhile came too late.
 */
export const backgroundEndedItself = (session: Expression, sequence: SQL) =>
  sql`EXISTS (
    SELECT 1 FROM turns bt
    WHERE bt.session_id = ${session} AND bt.sequence::text = ${sequence}
      AND ${saidLast("running")} = 'false' AND NOT ${stoppedByWorker})`;

/** Background work that went with its worker, by the turn that left it. */
export type BackgroundLost = {
  turnRowId: number;
  attemptId: string;
  /** Who asked for that turn; null for no person. */
  actorId: string | null;
};

/**
 * Notes, as the session's execution is seen gone and before its row lets go
 * of it, that the work its last turn left running stopped with it. Null, and
 * nothing written, where none ran, the worker or the engine had said how it
 * ended, or a person's stop of it is open, which is told as theirs.
 */
export async function recordBackgroundLost(
  tx: Database,
  sessionId: string,
  now: Date,
): Promise<BackgroundLost | null> {
  const work = await backgroundWorkOf(tx, { id: sessionId });
  if (work === null || work.stopping) return null;
  const [turn] = rowsOf<{
    id: number | string;
    attempt_id: string;
    actor_id: string | null;
  }>(
    await tx.execute(sql`
      SELECT bt.id, bt.attempt_id, bt.actor_id FROM turns bt
      WHERE bt.session_id = ${sessionId}::uuid
        AND bt.sequence = ${Number(work.turn_id)}
        AND ${saidLast("running")} IS DISTINCT FROM 'false'
        AND NOT ${stoppedByWorker}`),
  );
  if (turn === undefined) return null;
  const lost = {
    turnRowId: Number(turn.id),
    attemptId: turn.attempt_id,
    actorId: turn.actor_id,
  };
  await recordEvent(tx, {
    sessionId,
    type: "system",
    payload: {
      type: "system",
      subtype: BACKGROUND_TASKS_STOPPED_SUBTYPE,
      commands: [],
      reason: WORKER_GONE_REASON,
    },
    turnRowId: lost.turnRowId,
    attemptId: lost.attemptId,
    now,
  });
  return lost;
}

/**
 * How the work behind `session`'s last turn ended where it did not end by
 * itself, as a mark of that turn (endedTurnMark), else null. `:cut`: it was
 * stopped, by anyone and for whatever reason, went with its worker, or failed
 * at its end. `:left_on`: Werft stopped only what the agent left on, having
 * told the whole result. Asked once none of it runs.
 */
export const backgroundEndMark = (session: SessionAlias, id: Expression) =>
  sql`(
  SELECT 'idle:' || bt.sequence || CASE
      WHEN ${saidLast("failed")} = 'true' THEN ':cut'
      WHEN ${saidLast("running")} IS NOT DISTINCT FROM 'false'
        AND NOT ${stoppedByWorker} THEN NULL
      -- One that no worker took in time stopped nothing.
      WHEN EXISTS (
        SELECT 1 FROM control_intents bi JOIN receipts bs ON bs.id = bi.receipt_id
        WHERE bi.target_turn_id = bt.id AND bi.kind = 'interrupt'
          AND bi.settled_at IS NOT NULL AND bi.issued_at >= bt.ended_at
          AND bs.status = 'succeeded') THEN ':cut'
      WHEN ${stoppedByWorker} OR ${saidLast("running")} = 'true'
        OR (${session}.checkpoint_pending_reason = 'background_writer'
          AND ${session}.checkpoint_pending_attempt_id = bt.attempt_id
          AND NOT EXISTS (
            SELECT 1 FROM attempts ba
            WHERE ba.id = bt.attempt_id
              AND ba.execution_id = ${session}.execution_id))
        THEN CASE WHEN ${onlyLeftOn()} THEN ':left_on' ELSE ':cut' END
    END
  FROM turns bt
  WHERE bt.session_id = ${id} AND bt.status = 'completed'
    AND bt.sequence = (${lastTurnSequence(id, "mt")}))`;
