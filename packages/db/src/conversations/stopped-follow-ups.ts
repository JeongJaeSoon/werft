import { reminderToldText } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { channelKindOf } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  handedInVain,
  type ToldReminder,
  type TurnSources,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { endOpenTurns } from "./channel-turn-stops.ts";
import { decisionUnderWay, waitsInSession } from "./follow-up-rest.ts";
import {
  dropped,
  endOpen,
  followUpSources,
  ofSessionThread,
} from "./follow-up-wake.ts";
import { leftForLaterTurns } from "./input-texts.ts";

// What becomes of a thread's follow-ups as a person stops the work there, and
// as their next words take it on.

const idsOf = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * Takes back what the follow-ups of the session's thread were about to say, as
 * its work, or the turn that had them set, is stopped: a turn one woke ends
 * wherever it is, and what it decided is never said or done. The follow-up is
 * held for the person's next words. `postsTakenBack` cancels what the turns
 * had still to post, and answers those of them whose words went already: such
 * a turn stands. Under the session's lock, once the stop is written.
 */
export async function holdFollowUpsOfStop(
  tx: Database,
  sessionId: string,
  postsTakenBack: (turnIds: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<void> {
  const session = sql`${sessionId}::uuid`;
  // Their rows before the queue and the turns, as every end of one has it.
  await tx.execute(sql`
    SELECT 1 FROM conversation_follow_ups f
    WHERE f.state IN ('pending', 'held') AND ${ofSessionThread("f", sessionId)}
    ORDER BY f.id FOR UPDATE`);
  const live = rowsOf<{ id: string; decided: boolean }>(
    await tx.execute(sql`
      SELECT t.id::text AS id, t.state = 'decided' AS decided
      FROM conversation_turns t
      WHERE (t.state IN ('received', 'running') OR ${decisionUnderWay(sql.raw("t"))})
        AND EXISTS (SELECT 1 FROM conversation_follow_ups f
          WHERE (f.woken_turn_id = t.id OR EXISTS (
              SELECT 1 FROM conversation_turn_queue q
              WHERE q.turn_id = t.id AND q.input_id = f.id))
            AND ${ofSessionThread("f", sessionId)}
            AND ${waitsInSession(tx, session)})
      ORDER BY t.id`),
  );
  if (live.length === 0) return;
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('conversation_turn_queue'))`,
  );
  const ids = live.map((turn) => turn.id);
  const { ended } = await endOpenTurns(tx, ids, "interrupted");
  // One that decided before this had it is dealt with as such. Its writer
  // holds the turn, so what it posts is there to take back after.
  const decided = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT id::text AS id FROM conversation_turns
      WHERE id = ANY(${idsOf(ids)}) AND state = 'decided'
      ORDER BY id FOR UPDATE`),
  ).map((turn) => turn.id);
  const said = await postsTakenBack(decided);
  const givenUp = decided.filter((id) => !said.has(id));
  await tx.execute(sql`
    UPDATE conversation_turns SET given_up_at = now()
    WHERE id = ANY(${idsOf(givenUp)}) AND given_up_at IS NULL`);
  const cut = idsOf([...ended.map((turn) => turn.id), ...givenUp]);
  // One the cut turn set in its own place is held for it.
  await tx.execute(sql`
    UPDATE conversation_follow_ups f
    SET state = 'held', end_reason = 'work_stopped', held_at = now(),
      woken_turn_id = NULL
    WHERE f.state = 'pending' AND ${ofSessionThread("f", sessionId)}
      AND (f.woken_turn_id = ANY(${cut}) OR f.armed_turn_id = ANY(${cut})
        OR EXISTS (SELECT 1 FROM conversation_turn_queue q
          WHERE q.input_id = f.id AND q.turn_id = ANY(${cut})))`);
}

/** Whether what turn `told` was told is lost to the session. */
const toldInVain = (told: SQL) => sql`EXISTS (
  SELECT 1 FROM turns had WHERE had.id = ${told}
    AND ${handedInVain(sql.raw("had"))})`;

/**
 * Ends the follow-ups a stop of the session's work held, as it closes: no words
 * come there any more. Due or not yet, and those a turn was told in vain, which
 * the stop holds again. One asked for since the stop, or not held by a stop of
 * another turn, is as it was. Under the session's lock, once it is closed.
 */
export async function endFollowUpsOfClosed(
  tx: Database,
  sessionId: string,
): Promise<void> {
  const ofIt = ofSessionThread("f", sessionId);
  await endOpen(
    tx,
    sql`${ofIt} AND (f.end_reason IS NOT DISTINCT FROM 'work_stopped'
      OR ${waitsInSession(tx, sql`${sessionId}::uuid`)})`,
    dropped("work_closed"),
  );
  await tx.execute(sql`
    UPDATE conversation_follow_ups f
    SET ${dropped("work_closed")}, told_turn_id = NULL
    WHERE f.state = 'woken' AND f.note IS NOT NULL
      AND ${toldInVain(sql`f.told_turn_id`)} AND ${ofIt}`);
}

/**
 * The follow-ups that go with a turn as it is handed out: those of its
 * session's thread that came due while the work was stopped, once the turn
 * leaves no stop that holds them. Each is told once, and again with the next
 * turn where this one had it in vain. Its note only where all who read the
 * session may read the channel it was set in. A redelivery reads the same.
 */
export async function followUpsToldWith(
  tx: Database,
  turn: { id: number; sessionId: string },
): Promise<ToldReminder[]> {
  await tx.execute(sql`
    UPDATE conversation_follow_ups SET state = 'woken', end_reason = NULL,
      held_at = NULL, ended_at = now(), told_turn_id = ${turn.id}
    WHERE ((state = 'held' AND end_reason = 'work_stopped')
        OR (state = 'woken' AND ${toldInVain(sql`told_turn_id`)}))
      AND id IN (
        SELECT f.id FROM conversation_follow_ups f
        JOIN turns word ON word.id = ${turn.id}
        WHERE (f.state = 'held' OR f.told_turn_id <> word.id)
          AND ${ofSessionThread("f", turn.sessionId)}
          AND NOT ${waitsInSession(tx, sql`word.session_id`, sql.raw("word"))})`);
  const told = rowsOf<{
    note: string | null;
    created_at: Date | string;
    due_at: Date | string;
    sources: TurnSources;
    team_id: string | null;
    channel_id: string | null;
    source_ts: string;
  }>(
    await tx.execute(sql`
      SELECT CASE WHEN told.parent_conversation_id = f.conversation_id
            OR ${channelKindOf(sql`c`)} = 'public_channel'
          THEN ${leftForLaterTurns(sql`f.note`)} END AS note,
        f.created_at, f.due_at, ct.sources, c.team_id, c.channel_id, f.source_ts
      FROM conversation_follow_ups f
      JOIN conversation_turns ct ON ct.id = f.armed_turn_id
      JOIN conversations c ON c.id = f.conversation_id
      JOIN sessions told ON told.id = ${turn.sessionId}::uuid
      WHERE f.told_turn_id = ${turn.id}
      ORDER BY f.due_at, f.id`),
  );
  return told.map((row) => ({
    at: new Date(row.due_at),
    text: reminderToldText("thread", {
      createdAt: new Date(row.created_at),
      dueAt: new Date(row.due_at),
      note: row.note,
    }),
    sources: followUpSources(row.sources, {
      teamId: row.team_id,
      channelId: row.channel_id,
      ts: row.source_ts,
    }),
  }));
}
