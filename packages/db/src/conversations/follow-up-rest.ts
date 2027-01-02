import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  expression,
  handedInVain,
  sessionPausedByHand,
  waitsForWord,
} from "../sessions/index.ts";
import { threadWorkHere } from "./session-work.ts";

/** Turn `t` decided what is not in its thread, or done, yet. */
export const decisionUnderWay = (t: SQL) => sql`(
  ${t}.state = 'decided' AND ${t}.given_up_at IS NULL
  AND (${t}.slack_status_reset_at IS NULL OR EXISTS (
    SELECT 1 FROM slack_outbox going WHERE going.conversation_turn_id = ${t}.id
      AND going.status IN ('pending', 'sending'))))`;

/** Whether a turn had follow-up `f` for good, or no turn of its session will. */
export const toldForGood = () => sql`EXISTS (
  SELECT 1 FROM turns had JOIN sessions s ON s.id = had.session_id
  WHERE had.id = f.told_turn_id
    AND ((had.ended_at IS NOT NULL AND NOT ${handedInVain(sql.raw("had"))})
      OR s.admission_state = 'closed'))`;

/**
 * The turns of `session` that began with the message follow-up `f` was set
 * for: a stop of one of them alone is a stop of what was set there.
 */
const turnsSetFor = (session: SQL) => sql`
  SELECT setter.sequence FROM turns setter
  WHERE setter.session_id = ${session}
    AND setter.slack_message ->> 'ts' = f.source_ts`;

/**
 * When follow-up `f` was asked for: its arming turn's time, though that set it
 * later. One set again after a restart was asked for as it was set again.
 */
const askedAt = sql`coalesce(CASE WHEN f.rearmed_from IS NULL THEN (
    SELECT setter.created_at FROM conversation_turns setter
    WHERE setter.id = f.armed_turn_id) END, f.created_at)`;

/**
 * Whether follow-up `f`, of the thread `session` is the work of, waits for a
 * person's next words (`waitsForWord`); with `word`, once that queued turn of
 * the session is handed out.
 */
export const waitsInSession = (db: Database, session: SQL, word?: SQL) =>
  waitsForWord(db, session, { setBy: turnsSetFor(session), askedAt }, word);

/**
 * The same of follow-up `f`, whichever session is its thread's work now. A
 * closed one takes no words, so nothing waits for any there.
 */
export const followUpWaitsForWord = (db: Database) => sql<boolean>`EXISTS (
  SELECT 1 FROM sessions work
  WHERE work.id = ${threadWorkHere(sql`f.agent_id`, sql`f.topic_id`)}
    AND work.admission_state <> 'closed'
    AND ${waitsInSession(db, sql`work.id`)})`;

/**
 * Lets go of the follow-ups held for words that no session of their thread
 * waits for any more: it left the thread or was hidden since. Each is judged
 * at its time again, as one nothing held.
 */
export async function releaseHeldFollowUps(db: Database): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_follow_ups f
    SET state = 'pending', end_reason = NULL, held_at = NULL
    WHERE f.state = 'held' AND f.end_reason = 'work_stopped'
      AND NOT ${followUpWaitsForWord(db)}`);
}

/** Whether follow-up `f` is to come due, and its thread's work is paused. */
export const followUpWorkPaused = () => sql<boolean>`(f.state = 'pending'
  AND EXISTS (SELECT 1 FROM sessions work
    WHERE work.id = ${threadWorkHere(sql`f.agent_id`, sql`f.topic_id`)}
      AND ${sessionPausedByHand(expression(sql`work.id`))}))`;

/** Whether follow-up `f` is open and stopped with its work, due or not yet. */
export const followUpWorkStopped = (db: Database) => sql<boolean>`(
  f.ended_at IS NULL AND (f.end_reason IS NOT DISTINCT FROM 'work_stopped'
    OR ${followUpWaitsForWord(db)}))`;
