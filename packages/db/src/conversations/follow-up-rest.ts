import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { handedInVain, waitsForWord } from "../sessions/index.ts";
import { threadWorkSession } from "./session-work.ts";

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
 * Whether follow-up `f`, of the thread `session` is the work of, waits for a
 * person's next words (`waitsForWord`); with `word`, once that queued turn of
 * the session is handed out.
 */
export const waitsInSession = (db: Database, session: SQL, word?: SQL) =>
  waitsForWord(db, session, turnsSetFor(session), word);

/** The same of follow-up `f`, whichever session is its thread's work now. */
export const followUpWaitsForWord = (db: Database) => sql<boolean>`EXISTS (
  SELECT 1 FROM sessions work
  WHERE work.id = ${threadWorkSession(sql`f.agent_id`, sql`f.topic_id`)}
    AND ${waitsInSession(db, sql`work.id`)})`;

/** Whether follow-up `f` is open and stopped with its work, due or not yet. */
export const followUpWorkStopped = (db: Database) => sql<boolean>`(
  f.ended_at IS NULL AND (f.end_reason IS NOT DISTINCT FROM 'work_stopped'
    OR ${followUpWaitsForWord(db)}))`;
