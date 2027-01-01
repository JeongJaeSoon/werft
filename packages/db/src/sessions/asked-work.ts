import {
  TERMINAL_TURN_STATUS_VALUES,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { sqlLiterals } from "../sql-literals.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";
import type { Expression } from "./session-fragments.ts";
import { stopNames, timeOf } from "./session-rest.ts";
import { ownTurn } from "./turn-projections.ts";

// The work a person asked for, as the turn that began it and every turn that
// carries it on (`turns.asked_sequence`): the platform cuts a turn and goes on
// in another, or runs a lost one again, and it is one piece of work still.
// `asked` is the sequence of the turn it began with.

/**
 * The Slack post the turns row `t` was asked with: a turn the platform carries
 * work on in keeps none of its own.
 */
export const askedPost = (t: SQL) => sql`coalesce(${t}.slack_message, (
  SELECT ap.slack_message FROM turns ap
  WHERE ap.session_id = ${t}.session_id AND ap.sequence = ${t}.asked_sequence))`;

const askedOf = (t: SQL) => sql`coalesce(${t}.asked_sequence, ${t}.sequence)`;

const setBy = (t: SQL) => sql`coalesce(${t}.asked_sequence,
  CASE WHEN ${timeOf(t)} IS NOT NULL
    THEN (${t}.requester_auth #>> '{carried_from,turn}')::int END)`;

/**
 * The turn whose words the turns row `t` answers: that of its work, and for
 * one a time woke, that of the turn that set the time, which may itself be one
 * a time woke.
 */
export const answeredTurn = (t: SQL) => sql`CASE
  WHEN ${t}.requester_auth ->> 'method' = 'wait' THEN (
    WITH RECURSIVE back (sequence, since) AS (
      SELECT ${t}.sequence, ${setBy(t)}
      UNION
      SELECT bt.sequence, ${setBy(sql`bt`)} FROM back
      JOIN turns bt ON bt.session_id = ${t}.session_id
        AND bt.sequence = back.since)
    SELECT min(back.sequence) FROM back)
  ELSE ${askedOf(t)} END`;

const ofWork = (t: SQL, session: Expression, asked: Expression) =>
  sql`${t}.session_id = ${session} AND ${askedOf(t)} = ${asked}`;

/**
 * Whether turn `w` was given turn `m`'s input as well as its own: taken along,
 * put first, or quoted from work that was not saved.
 */
const givenToo = (w: SQL, m: SQL) => sql`(${m}.session_id = ${w}.session_id
  AND (${m}.taken_along_by = ${w}.sequence
    OR ${m}.sequence = ${w}.prepended_turn
    OR (${m}.sequence > ${w}.quoted_after
      AND ${m}.sequence <= ${w}.quoted_through)))`;

/** The turns `w` of the work turn `gave` is of, up to it. */
const upTo = (session: Expression, gave: Expression) => sql`turns gt
  JOIN turns w ON w.session_id = gt.session_id AND w.sequence <= gt.sequence
    AND ${askedOf(sql`w`)} = ${askedOf(sql`gt`)}
  WHERE gt.session_id = ${session} AND gt.sequence = ${gave}`;

/**
 * Whether what turn `gave` did was done for the message `asked` alone: it is of
 * that work, which was given no other message by then.
 */
export const doneForMessage = (
  session: Expression,
  gave: Expression,
  asked: Expression,
) => sql`(EXISTS (SELECT 1 FROM ${upTo(session, gave)}
      AND ${askedOf(sql`gt`)} = ${asked})
  AND NOT EXISTS (SELECT 1 FROM ${upTo(session, gave)}
    AND (EXISTS (SELECT 1 FROM turns m WHERE ${givenToo(sql`w`, sql`m`)}
        AND ${askedOf(sql`m`)} <> ${askedOf(sql`w`)})
      OR (SELECT count(*) FROM conversation_inputs i
        WHERE i.turn_id = w.id) > 1)))`;

/** Whether the message `asked` was among what turn `gave` was at work on. */
export const doneWithMessage = (
  session: Expression,
  gave: Expression,
  asked: Expression,
) => sql`EXISTS (SELECT 1 FROM ${upTo(session, gave)}
  AND (${askedOf(sql`gt`)} = ${asked}
    OR EXISTS (SELECT 1 FROM turns m WHERE ${givenToo(sql`w`, sql`m`)}
      AND ${askedOf(sql`m`)} = ${asked})))`;

// Parked on a request that is still open: what answers it goes on from there.
const waitsParked = (t: SQL) => sql`EXISTS (
  SELECT 1 FROM pending_requests pr WHERE pr.turn_id = ${t}.id
    AND pr.parked_at IS NOT NULL AND pr.settled_at IS NULL)`;

/** Whether a turn of the work runs, waits to, or is parked on a person. */
export const workGoing = (
  session: Expression,
  asked: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns wt WHERE ${ofWork(sql`wt`, session, asked)}
    AND (wt.status NOT IN (${sqlLiterals(TERMINAL_TURN_STATUS_VALUES)})
      OR (wt.status = 'interrupted' AND ${waitsParked(sql`wt`)})))`;

/**
 * Whether a person stopped the work, at whichever of its turns, and nobody
 * pressed [Continue] on it since: one ended interrupted that neither the
 * platform nor a person carried on, or its last was cancelled, or cut off by
 * an emergency stop or a hide, or lost once a stop named it.
 */
export const workStopped = (
  session: Expression,
  asked: Expression,
) => sql`EXISTS (
  SELECT 1 FROM turns wt WHERE ${ofWork(sql`wt`, session, asked)}
    AND CASE wt.status
      WHEN 'interrupted' THEN NOT ${waitsParked(sql`wt`)} AND NOT EXISTS (
        SELECT 1 FROM turns nt WHERE ${ofWork(sql`nt`, session, asked)}
          AND nt.sequence > wt.sequence
          AND ((nt.requester_auth #>> '{carried_from,turn}' = wt.sequence::text
              AND nt.requester_auth #>> '{carried_from,reason}'
                IN (${sqlLiterals(["continuation", CARRIED_BY_BOUNDARY_STOP])}))
            OR (nt.prepended_turn = wt.sequence
              AND nt.prepend_skip_reason = 'continuation')))
      ELSE (wt.status = 'cancelled' OR (wt.status = 'failed'
          AND (wt.terminal_reason IN (${sqlLiterals([
            TURN_EMERGENCY_STOPPED_REASON,
            TURN_CONVERSATION_HIDDEN_REASON,
          ])}) OR ${stopNames(sql`wt.session_id`, sql`wt.sequence`)})))
        AND NOT EXISTS (
          SELECT 1 FROM turns nt WHERE ${ofWork(sql`nt`, session, asked)}
            AND nt.sequence > wt.sequence) END)`;

/**
 * Whether the session has other work to do, or did some, since `since`. Not
 * what was cancelled before it began, or a rest set aside.
 */
export const otherWorkSince = (
  session: Expression,
  asked: Expression,
  since: SQL,
) => sql`EXISTS (
  SELECT 1 FROM turns lt WHERE lt.session_id = ${session}
    AND lt.sequence > ${asked}
    AND coalesce(lt.asked_sequence, lt.sequence) <> ${asked}
    AND coalesce(lt.ended_at, 'infinity') > ${since}
    AND (lt.status <> 'cancelled' OR lt.started_at IS NOT NULL)
    AND ${ownTurn(sql`lt`)})`;
