import {
  CLOSING_ADMISSION_STATES,
  type HandoffEndReason,
  type HandoffId,
  TURN_AGENT_DELETED_REASON,
  type TurnStatus,
  UNFINISHED_TURN_STATUSES,
} from "@werft-ai/contracts";
import { maskSecrets } from "@werft-ai/platform";
import { checkedAside, SecretFilterError } from "@werft-ai/system";
import { eq, type SQL, sql } from "drizzle-orm";
import { dbNow, fromDbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs } from "../schema.ts";
import {
  answeredUnsaved,
  type BudgetEnd,
  budgetEndOfTurn,
  cancelQueuedInput,
  finalAnswers,
  mayGoOnFromCut,
  ownTurn,
  parkStanding,
  sessionAlias,
  sessionCleanedUp,
  sessionRests,
  stoppedBy,
  waitsAtSave,
  waitsOnPerson,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { takeUp } from "./handoff-looks.ts";
import {
  ANSWER_TRIES_MAX,
  type HandoffRow,
  lockHandoff,
  moveHandoff,
  readInSession,
  resultKey,
  writeMessage,
} from "./handoff-rows.ts";

/** The condition other domains hold a session's end back by: a wait is open. */
export type SessionGoesOn = (session: "s") => SQL<boolean>;

/** The turn the session `s` ran last. */
const lastTurn = () => sql`LEFT JOIN LATERAL (
  SELECT t.id, t.sequence, t.status, t.terminal_reason,
    ${answeredUnsaved(sql.raw("t"))} AS unsaved
  FROM turns t WHERE t.session_id = s.id AND ${ownTurn(sql.raw("t"))}
  ORDER BY t.sequence DESC LIMIT 1) last ON true`;

/** Whether the handoff `u` waits for a word of its giver's. */
const WAITS = sql<boolean>`u.state IN ('asking', 'held')`;

/** Whether it does, and the word is there to be brought to its session. */
export const ANSWERED = sql<boolean>`(${WAITS} AND EXISTS (
  SELECT 1 FROM handoff_messages a WHERE a.handoff_id = u.id
    AND a.kind = 'answer' AND a.delivered_at IS NULL))`;

/** Whether the session `s` is over, whatever ended it. */
export const SESSION_OVER = sql<boolean>`(
  s.admission_state IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
  OR s.source_deleted_at IS NOT NULL)`;

/** Whether no turn of the session `s` runs, is in line or waits for a person. */
const runsNothing = () => sql<boolean>`(NOT EXISTS (
    SELECT 1 FROM turns t WHERE t.session_id = s.id
      AND t.status IN (${sqlLiterals(UNFINISHED_TURN_STATUSES)}))
  AND ${parkStanding("s")} IS DISTINCT FROM 'open')`;

/**
 * Whether the session `s` that asked its giver can take no answer any more. One
 * that rests on a denial goes on from none: it is another agent's word.
 */
const askingOver = () => sql<boolean>`(${SESSION_OVER}
  OR ${sessionCleanedUp(sql`s.id`)}
  OR (${sessionRests(sql`s.id`)} AND ${runsNothing()}))`;

/**
 * Whether the work of the session `s` is over: it was cut off and stays so, or
 * it runs no turn, none is in line or parked till a person answers, nothing it
 * waits for will wake it, and it does not go on from a cut-off turn. One that
 * rests on a denial is woken by nothing: no person writes to it. A turn
 * that is run again, or one an answer queues, is written with the end of the
 * one before it, so it is never missed in between.
 */
const workOver = (goesOn: SessionGoesOn) => sql<boolean>`(
  ${SESSION_OVER} OR ${waitsOnPerson("s")}
  OR ((NOT ${goesOn("s")} OR ${sessionRests(sql`s.id`)})
    AND NOT ${mayGoOnFromCut("s")} AND ${runsNothing()}))`;

type EndedWork = {
  source_deleted: boolean;
  waits_on_person: boolean;
  /** Its last answer, if any, is not what the work came to. */
  unfinished: boolean;
  not_answered: boolean;
  turn_id: number;
  sequence: number;
  status: TurnStatus;
  terminal_reason: string | null;
  /** That turn gave its last answer, and only its work was lost. */
  unsaved: boolean;
  budget_end: BudgetEnd | null;
};

const answerOf = async (tx: Database, turnId: number): Promise<string> =>
  (await finalAnswers(tx, [turnId])).get(turnId) ?? "";

/**
 * What a session answered last, and that with its secrets hidden: null for one
 * that could not be checked, however often it was tried.
 */
export type CheckedAnswer = { answer: string; masked: string | null };

/**
 * The answer the handoff's work would end with now. All of it is masked, since
 * a cut leaves a piece of a secret that no rule knows. Done ahead of the
 * transaction: a long one may take seconds, and holds no row meanwhile.
 */
export async function checkedAnswer(
  db: Database,
  id: HandoffId,
): Promise<CheckedAnswer | null> {
  const [last] = rowsOf<{ turn_id: number }>(
    await db.execute(sql`
      SELECT last.id::int AS turn_id
      FROM agent_handoffs u JOIN sessions s ON s.id = u.receiver_session_id
        ${lastTurn()}
      WHERE u.id = ${id}::uuid AND u.state = 'working'
        AND (last.status = 'completed' OR last.unsaved)`),
  );
  if (last === undefined) return null;
  const answer = await answerOf(db, last.turn_id);
  try {
    return { answer, masked: await checkedAside(() => maskSecrets(answer)) };
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    const [counted] = await db
      .update(agentHandoffs)
      .set({ answerTries: sql`${agentHandoffs.answerTries} + 1` })
      .where(eq(agentHandoffs.id, id))
      .returning({ tries: agentHandoffs.answerTries });
    // It may be checked yet: the next look tries again.
    if ((counted?.tries ?? 0) < ANSWER_TRIES_MAX) throw error;
    return { answer, masked: null };
  }
}

function endOf(work: EndedWork, answer: string): HandoffEndReason {
  if (work.source_deleted) return "source_deleted";
  if (work.not_answered) return "not_answered";
  // The last turn may be one in line behind the turn that was cut off.
  if (work.waits_on_person && work.unfinished && work.budget_end === null) {
    return "failed";
  }
  switch (work.unsaved ? "completed" : work.status) {
    case "completed":
      return answer === "" ? "failed" : "done";
    case "interrupted":
    case "cancelled":
      if (work.terminal_reason === "requester_disabled") return "asker_gone";
      return work.terminal_reason === TURN_AGENT_DELETED_REASON
        ? "agent_unavailable"
        : "stopped";
    case "failed":
      return work.budget_end === "budget_zero"
        ? "no_budget"
        : (work.budget_end ?? "failed");
    // Its session closed under it.
    case "queued":
    case "running":
    case "needs_input":
      return "stopped";
    case "outcome_unknown":
      return "failed";
  }
}

export const endedWork = (
  db: Database,
  goesOn: SessionGoesOn,
  limit: number,
): Promise<HandoffId[]> =>
  takeUp(
    db,
    {
      joins: sql`JOIN sessions s ON s.id = u.receiver_session_id`,
      which: sql`((u.state = 'working' AND ${workOver(goesOn)})
        OR (${WAITS} AND (${askingOver()} OR ${waitsOnPerson("s")})))`,
    },
    limit,
  );

/** What the settling of a handoff asks of other domains. */
export type HandoffEndParts = {
  /** Whether something the session waits for will wake it. */
  goesOn: SessionGoesOn;
  /** Ends what a session waits for, its row held: it wakes it no more. */
  endWaits(tx: Database, sessionId: string): Promise<void>;
};

/** Whether the session `s` goes on with nothing in line or waited for. */
const goesNoFurther = () => sql<boolean>`(${waitsOnPerson("s")}
  OR ${sessionRests(sql`s.id`)})`;

/**
 * Holds the handoff's session where it was cut off and stays so, or rests on
 * a denial, before the handoff itself: an answer it takes locks the two in
 * that order.
 */
async function holdStopped(tx: Database, id: HandoffId): Promise<boolean> {
  const held = rowsOf(
    await tx.execute(sql`
      SELECT s.id FROM sessions s
      WHERE s.id = (SELECT u.receiver_session_id FROM agent_handoffs u
          WHERE u.id = ${id}::uuid)
        AND ${goesNoFurther()}
      FOR UPDATE OF s`),
  );
  return held.length > 0;
}

/**
 * Ends the handoff, `u` in the lists above, with what its session came to. One
 * that has moved on meanwhile is left: it is judged again under the lock. With
 * the work of a session that was cut off, or stopped by a denial, end the
 * input in line there and what it waits for, so neither has it go on with work
 * that is over. Work that answered since `checked` was read waits for the next
 * look.
 */
export async function settleHandoff(
  tx: Database,
  { goesOn, endWaits }: HandoffEndParts,
  id: HandoffId,
  checked: CheckedAnswer | null,
): Promise<void> {
  const held = await holdStopped(tx, id);
  const handoff = await lockHandoff(tx, { id });
  const sessionId = handoff?.receiverSessionId ?? null;
  if (handoff === null || sessionId === null) return;
  const cutOff = held && (await stillCutOff(tx, sessionId));
  const { state } = handoff;
  let ended = cutOff;
  if (state === "working") {
    const settled = await settleWork(tx, goesOn, handoff, cutOff, checked);
    if (settled === "unchecked") return;
    ended = settled || cutOff;
  } else if (state === "asking" || state === "held") {
    ended = await settleAsking(tx, handoff, cutOff);
  } else return;
  if (!held || !ended) return;
  await cancelQueuedInput(tx, {
    sessionId,
    now: await dbNow(tx),
    ...stoppedBy("the end of the work another agent handed on"),
  });
  await endWaits(tx, sessionId);
}

async function stillCutOff(tx: Database, sessionId: string): Promise<boolean> {
  const still = rowsOf(
    await tx.execute(sql`SELECT 1 FROM sessions s
      WHERE s.id = ${sessionId}::uuid AND ${waitsOnPerson("s")}`),
  );
  return still.length > 0;
}

/**
 * Ends work that waits for an answer its session can take no more; false for
 * one that can.
 */
async function settleAsking(
  tx: Database,
  handoff: HandoffRow,
  cutOff: boolean,
): Promise<boolean> {
  // The turn that asked is no result, however it ended.
  const [over] = rowsOf<{ source_deleted: boolean }>(
    await tx.execute(sql`
      SELECT s.source_deleted_at IS NOT NULL AS source_deleted
      FROM sessions s
      WHERE s.id = ${handoff.receiverSessionId}::uuid
        AND (${cutOff}::boolean OR ${askingOver()})`),
  );
  if (over === undefined) return false;
  await moveHandoff(tx, handoff, {
    state: "ended",
    reason: over.source_deleted
      ? "source_deleted"
      : cutOff
        ? "failed"
        : "stopped",
  });
  return true;
}

const unansweredFor = (afterMs: number) => sql`(${WAITS} AND NOT ${ANSWERED}
  AND (SELECT max(q.created_at) FROM handoff_messages q
    WHERE q.handoff_id = u.id AND q.kind = 'question')
    <= ${fromDbNow(-afterMs)})`;

export const unanswered = (
  db: Database,
  limit: number,
  afterMs: number,
): Promise<HandoffId[]> => takeUp(db, { which: unansweredFor(afterMs) }, limit);

/** Ends the handoff if its question still has no answer. */
export async function endUnanswered(
  tx: Database,
  id: HandoffId,
  afterMs: number,
): Promise<void> {
  const handoff = await lockHandoff(tx, { id });
  if (handoff === null) return;
  const still = rowsOf(
    await tx.execute(sql`SELECT 1 FROM agent_handoffs u
      WHERE u.id = ${id}::uuid AND ${unansweredFor(afterMs)}`),
  );
  if (still.length === 0) return;
  await moveHandoff(tx, handoff, { state: "ended", reason: "not_answered" });
}

/**
 * Ends work that is over; false for one that went on meanwhile, "unchecked"
 * for one whose answer is not the one that was checked.
 */
async function settleWork(
  tx: Database,
  goesOn: SessionGoesOn,
  handoff: HandoffRow,
  cutOff: boolean,
  checked: CheckedAnswer | null,
): Promise<boolean | "unchecked"> {
  const { id, receiverSessionId } = handoff;
  if (receiverSessionId === null) return false;
  const [work] = rowsOf<EndedWork>(
    await tx.execute(sql`
      SELECT s.source_deleted_at IS NOT NULL AS source_deleted,
        ${waitsOnPerson("s")} AS waits_on_person,
        ${waitsAtSave(sessionAlias("s"))} OR ${goesOn("s")}
          OR NOT (last.status = 'completed' OR last.unsaved) AS unfinished,
        ${parkStanding("s")} IS NOT DISTINCT FROM 'lapsed' AS not_answered,
        last.id::int AS turn_id, last.sequence, last.status,
        last.terminal_reason, last.unsaved,
        ${budgetEndOfTurn(sql`s.id`, sql`last.id`)} AS budget_end
      FROM sessions s ${lastTurn()}
      WHERE s.id = ${receiverSessionId}::uuid AND ${workOver(goesOn)}`),
  );
  // One cut off since its session was looked at is ended at the next look.
  if (work === undefined || work.waits_on_person !== cutOff) return false;
  const answer =
    work.status === "completed" || work.unsaved
      ? await answerOf(tx, work.turn_id)
      : "";
  let reason = endOf(work, answer);
  if (reason === "done") {
    if (checked?.answer !== answer) return "unchecked";
    if (checked.masked === null) reason = "failed";
    else
      await writeMessage(tx, id, {
        kind: "result",
        writtenKey: resultKey(work),
        text: checked.masked,
        read: await readInSession(tx, receiverSessionId, work.sequence),
      });
  }
  await moveHandoff(tx, handoff, { state: "ended", reason });
  return true;
}
