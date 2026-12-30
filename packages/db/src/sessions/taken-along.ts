import { TURN_TAKEN_ALONG_REASON } from "@werft-ai/contracts";
import {
  reminderToldText,
  type TakenAlongInput,
  takenAlongText,
} from "@werft-ai/platform";
import { and, asc, eq, gt, type SQL, sql } from "drizzle-orm";
import { DB_NOW, dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";
import { failInputReceipts, settleCancelledTurns } from "./cancelled-turns.ts";
import { type InputSources, readCutOff } from "./cut-off-input.ts";
import { settleStatus } from "./session-events.ts";
import {
  everHeld,
  goesWithWord,
  handedInVain,
  leavesNoRest,
  timeOf,
  timeWaitsForWord,
} from "./session-rest.ts";
import type {
  SessionSourceParticipation,
  ToldReminder,
} from "./source-participation.ts";
import { cancelledFor } from "./turn-stops.ts";

/** What the receipt of an input set aside says. */
const SET_ASIDE = {
  code: "CONTROL_SUPERSEDED",
  message:
    "the session's work was stopped: the input does not run by itself, and is kept for the agent to read with the next message that takes the work on",
} as const;

/** The same, for an input set aside before its receipt was written. */
export async function settleSetAsideReceipt(
  tx: Database,
  input: { sessionId: string; sequence: number },
): Promise<void> {
  await failInputReceipts(tx, {
    sessionId: input.sessionId,
    cancelled: [input],
    now: await dbNow(tx),
    error: SET_ASIDE,
  });
}

/**
 * Has `sessionId` rest as its denied calls and its stops say. A queued turn
 * that waits the rest out is closed and never runs: its input is kept for the
 * turn that ends the rest, which takes along all that was. So does the next
 * one when that turn was handed it in vain, and whichever goes on from it when
 * it was lost. Called under the session's lock wherever a turn is queued, a
 * call denied, the work stopped or an input handed out; again, it changes
 * nothing. Returns how many it closed.
 */
export async function settleRest(
  tx: Database,
  sessionId: string,
): Promise<number> {
  if (!(await everHeld(tx, sessionId))) return 0;
  const queued = and(
    eq(turns.sessionId, sessionId),
    eq(turns.status, "queued"),
  );
  const cancelled = await tx
    .update(turns)
    .set({
      status: "cancelled",
      endedAt: DB_NOW,
      terminalReason: cancelledFor(TURN_TAKEN_ALONG_REASON),
    })
    .where(and(queued, goesWithWord(tx, TURNS)))
    .returning({ id: turns.id, sequence: turns.sequence });
  if (cancelled.length > 0) {
    const now = await dbNow(tx);
    await settleCancelledTurns(tx, {
      sessionId,
      cancelled,
      now,
      error: SET_ASIDE,
    });
    await settleStatus(tx, { sessionId, now });
  }
  // What came of a time goes with the word its own wait is for, while that
  // wait is open for it. A word in line that has it gives it back once the
  // wait is not: over, held by another stop, or come anew.
  await tx
    .update(turns)
    .set({ takenAlongBy: null })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.terminalReason, TURN_TAKEN_ALONG_REASON),
        sql`${turns.takenAlongBy} IN (SELECT q.sequence FROM turns q
          WHERE q.session_id = ${sessionId}::uuid AND q.status = 'queued')`,
        sql`EXISTS (SELECT 1 FROM agent_waits w
          WHERE w.id = ${timeOf(TURNS)} AND NOT ${openForWord(TURNS)})`,
      ),
    );
  const wordOfWait = sql`
    SELECT q.sequence FROM turns q
    WHERE q.session_id = w.session_id AND q.status = 'queued'
      AND NOT ${timeWaitsForWord(tx, sql`w.id`, sql.raw("q"))}
    ORDER BY q.sequence LIMIT 1`;
  await tx.execute(sql`
    UPDATE turns h SET taken_along_by = word.sequence
    FROM agent_waits w, LATERAL (${wordOfWait}) word
    WHERE h.session_id = ${sessionId}::uuid
      AND h.terminal_reason = ${TURN_TAKEN_ALONG_REASON}
      AND w.id = ${timeOf(sql.raw("h"))} AND ${openForWord(sql.raw("h"))}
      AND h.taken_along_by IS DISTINCT FROM word.sequence
      AND ${notTakenYet(sql.raw("h"))}`);
  const [word] = await tx
    .select({ sequence: turns.sequence })
    .from(turns)
    .where(and(queued, leavesNoRest(TURNS)))
    .orderBy(asc(turns.sequence))
    .limit(1);
  if (word === undefined) return cancelled.length;
  await tx
    .update(turns)
    .set({ takenAlongBy: word.sequence })
    .where(
      and(
        eq(turns.sessionId, sessionId),
        eq(turns.terminalReason, TURN_TAKEN_ALONG_REASON),
        sql`${turns.takenAlongBy} IS DISTINCT FROM ${word.sequence}`,
        sql`${timeOf(TURNS)} IS NULL`,
        notTakenYet(TURNS),
      ),
    );
  return cancelled.length;
}

const TURNS = sql.raw('"turns"');

/**
 * Whether the set-aside turn `h` is what a word is to be told of wait `w`, for
 * a time: the last turn it woke, while it stands.
 */
const openForWord = (h: SQL) => sql`(w.state = 'waking' AND NOT EXISTS (
  SELECT 1 FROM turns anew
  WHERE anew.session_id = ${h}.session_id AND anew.sequence > ${h}.sequence
    AND ${timeOf(sql.raw("anew"))} = w.id))`;

/** Whether no turn took the set-aside turn `h` along yet, or only in vain. */
export const notTakenYet = (h: SQL) => sql`(${h}.taken_along_by IS NULL
  OR EXISTS (SELECT 1 FROM turns took
    WHERE took.session_id = ${h}.session_id
      AND took.sequence = ${h}.taken_along_by
      AND ${handedInVain(sql.raw("took"))}))`;

/**
 * Each input of a session that was set aside, with every turn that was handed
 * it: the one it names, and those before that ended the rest too, which worked
 * with it until they were lost (`handedInVain`). Whether a turn ended the rest
 * is judged once a turn, not once for each input: the judgment reads them all.
 */
export async function handedAlong(
  db: Database,
  sessionId: string,
): Promise<{ input: number; turn: number }[]> {
  const t = sql.raw("t");
  return rowsOf(
    await db.execute(sql`
      WITH aside AS MATERIALIZED (
        SELECT h.sequence AS input, took.sequence AS turn, h.ended_at AS since,
          COALESCE(took.delivery_started_at, 'infinity') AS until
        FROM turns h
        JOIN turns took ON took.session_id = h.session_id
          AND took.sequence = h.taken_along_by
        WHERE h.session_id = ${sessionId}::uuid),
      word AS MATERIALIZED (
        SELECT t.sequence AS turn, t.delivery_started_at AS at
        FROM turns t
        WHERE t.session_id = ${sessionId}::uuid
          AND t.delivery_started_at >= (SELECT min(since) FROM aside)
          AND t.delivery_started_at < (SELECT max(until) FROM aside)
          AND ${leavesNoRest(t, sql.raw("t.delivery_started_at"))})
      SELECT input, turn FROM aside
      UNION ALL
      SELECT aside.input, word.turn FROM aside
      JOIN word ON word.at >= aside.since AND word.at < aside.until`),
  );
}

/**
 * Has a turn handed out name what it takes along among what it inherited:
 * what came behind it, as it was queued with what came before, and `reminders`.
 */
export async function nameTakenAlong(
  tx: Database,
  turn: { id: number; sessionId: string; sequence: number },
  sources: Pick<SessionSourceParticipation, "alsoInheriting">,
  reminders: readonly ToldReminder[],
): Promise<void> {
  const behind = await tx
    .select({ sources: turns.sources })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        eq(turns.takenAlongBy, turn.sequence),
        gt(turns.sequence, turn.sequence),
      ),
    )
    .orderBy(asc(turns.sequence));
  if (behind.length + reminders.length === 0) return;
  const [its] = await tx
    .select({ sources: turns.sources })
    .from(turns)
    .where(eq(turns.id, turn.id));
  await tx
    .update(turns)
    .set({
      sources: sources.alsoInheriting(
        its?.sources ?? null,
        [...behind, ...reminders].map((one) => one.sources),
      ),
    })
    .where(eq(turns.id, turn.id));
}

/**
 * What goes ahead of a turn's input for what it takes along, `reminders` among
 * it; null for a turn that takes nothing. A redelivery reads the same.
 */
export async function takenAlongLine(
  tx: Database,
  turn: { sessionId: string; sequence: number },
  workspaceId: string | null,
  sources: InputSources,
  reminders: readonly ToldReminder[],
): Promise<string | null> {
  const along = await tx
    .select({
      sessionId: turns.sessionId,
      sequence: turns.sequence,
      message: turns.message,
      sources: turns.sources,
      at: turns.createdAt,
      // What a turn the time woke is asked is not asked of this one.
      reminder: sql<{
        created_at: string;
        due_at: string;
        note: string | null;
      } | null>`(
        SELECT jsonb_build_object('created_at', w.created_at,
          'due_at', w.due_at, 'note', w.note)
        FROM agent_waits w WHERE w.id = ${timeOf(TURNS)})`,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, turn.sessionId),
        eq(turns.takenAlongBy, turn.sequence),
        // The platform's own word to go on, which brought nothing.
        sql`${turns.requesterAuth} #>> '{carried_from,reason}'
          IS DISTINCT FROM ${CARRIED_BY_BOUNDARY_STOP}`,
        // A run of a lost turn's input again: that input is put first.
        sql`${turns.prependSkipReason} IS DISTINCT FROM 'retry'`,
      ),
    )
    .orderBy(asc(turns.sequence));
  const inputs: TakenAlongInput[] = [];
  for (const { at, reminder, ...input } of along) {
    const read = await readCutOff(tx, input, workspaceId, sources);
    if (!("text" in read)) inputs.push({ at, text: null });
    else if (reminder === null) inputs.push({ at, text: read.text });
    else {
      const text = reminderToldText("session", {
        createdAt: new Date(reminder.created_at),
        dueAt: new Date(reminder.due_at),
        note: reminder.note,
      });
      inputs.push({ at, text, reminder: true });
    }
  }
  const told = reminders.map(({ at, text }) => ({ at, text, reminder: true }));
  return takenAlongText(
    [...inputs, ...told].sort((a, b) => a.at.getTime() - b.at.getTime()),
  );
}
