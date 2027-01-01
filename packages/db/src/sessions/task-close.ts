import { randomUUID } from "node:crypto";
import {
  type SessionTask,
  type TaskClosedBy,
  type TaskClosedReason,
  taskClosedReasonSchema,
  taskClosingSchema,
  taskInterpretationSchema,
} from "@werft-ai/contracts";
import {
  type Principal,
  type RequesterCloseReason,
  sessionWorkClosed,
  type TaskCloseOutcome,
  type TaskCloses,
  type TaskTimeRulesApplied,
} from "@werft-ai/platform";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { events, sessions } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import {
  closeAtomic,
  IDLE_RULE,
  PULL_REQUEST_EVENT,
  taskClosePayloadHash,
} from "./close-control.ts";
import {
  refuseCloseWithoutSurface,
  type SessionCloseParticipation,
  type ThreadScope,
} from "./close-participation.ts";
import { lockSessionForControl } from "./control-locks.ts";
import {
  activeRestorable,
  type TimeRuleFacts,
  timeRuleVerdict,
} from "./dormant.ts";
import type { ClosedWorkParticipation } from "./handed-participation.ts";
import { sessionHidden } from "./hidden-session.ts";
import { resumableFromStopped } from "./recovery-control.ts";
import { recordEvent } from "./session-events.ts";
import { CLOSING_ADMISSION_STATES } from "./status-sets.ts";
import { STOP_BEFORE_START } from "./stop-control.ts";
import { ownTurn } from "./turn-projections.ts";

/** Who past closes by the removed `admin close-session` command name. */
const OPERATOR_CLI = "operator_cli";

/** The stream record of a task its time rules set aside. */
const TASK_DORMANT_SUBTYPE = "task_dormant";

// A session that moves between the read and the close is read again.
const REVISION_ATTEMPTS = 3;

/** A task its pull requests or its time rules, read under its lock, no longer close. */
const notDue = new TxSignal("not_due");

/**
 * The reason a task's pull requests close it with: any merged since it
 * became a task (SETTLED_AS_TASK), completed; else one closed since then
 * with none open, cancelled. Read under the session's lock,
 * which saving a pull request takes first too, so one saved before the close
 * is seen. The rows are not locked: a refresh holds its row while it waits
 * on the session (queueAchievementJudgment), and one not committed yet
 * settles after the close. Its event rules are read again there too: a hand-off
 * taken back after the pass chose it is no task any more, and one that waits
 * for something outside is closed once its wait ends.
 */
async function pullRequestReason(
  tx: Database,
  sessionId: string,
  close: SessionCloseParticipation,
): Promise<TaskClosedReason> {
  const [rules] = rowsOf<{ on: boolean | null }>(
    await tx.execute(sql`
      SELECT (s.task_closing ->> 'eventRules')::boolean
        AND NOT ${close.hasOpenWait("s")} AS on
      FROM ${sessions} s WHERE s.id = ${sessionId}::uuid`),
  );
  if (rules?.on !== true) throw notDue.abort();
  const prs = rowsOf<{ state: string; since: boolean }>(
    await tx.execute(sql`
      SELECT o.state, ${settledAsTask(close)} AS since
      FROM session_outcomes o JOIN ${sessions} s ON s.id = o.session_id
      WHERE o.session_id = ${sessionId}::uuid
        AND o.type = 'github_pull_request'`),
  );
  const settled = (state: string) =>
    prs.some((pr) => pr.state === state && pr.since);
  if (settled("merged")) return "completed";
  if (settled("closed") && !prs.some((pr) => pr.state === "open")) {
    return "cancelled";
  }
  throw notDue.abort();
}

/**
 * Whether pull request `o` of session `s` settled as its task's: any of a
 * task opened as one (it has an interpretation); of a standalone session
 * handed to from a DM, one merged or closed on GitHub at or
 * after the hand-off; never handed off, any. Never one that had settled before
 * its first read. An open one still holds a cancel back, whenever it was opened.
 */
const settledAsTask = (close: SessionCloseParticipation) => sql`(
  o.metadata ->> 'settled_before_read' IS NULL AND (
  s.task_interpretation IS NOT NULL
  OR ${close.notHandedOff("s")}
  OR CASE o.state
      WHEN 'merged' THEN coalesce(o.merged_at, o.state_changed_at)
      -- No close time on a closed one: a reopen not refreshed yet.
      WHEN 'closed' THEN o.closed_at
      ELSE o.state_changed_at
    END >= ${close.handedOffAt("s")}))`;

/** Whether task `s`'s turns, or the time they ran (`a`), reached its limits. */
const LIMITS_REACHED = sql`(
  a.turns >= (s.task_interpretation -> 'limits' ->> 'turns')::int
  OR a.worked >= make_interval(
    hours => (s.task_interpretation -> 'limits' ->> 'hours')::int))`;

/** Days after task `s`'s last activity its idle rule, and its quiet rule, come due. */
const IDLE_DAYS = sql`make_interval(days => (s.task_closing ->> 'idleDays')::int)`;
const QUIET_DAYS = sql`make_interval(
  days => (s.task_closing ->> 'quietAfterLimitDays')::int)`;

/** One waiting on a recovery decision gets its full idle days to decide. */
const QUIET_RULE_STATES = sql`s.admission_state <> 'recovery_required'`;

/**
 * When task `s`'s time rules come due, for the session detail's estimate:
 * TIME_RULE_DUE's own bounds turned around, idle days after its last
 * activity, or its quiet days once it reached its limits, whichever is
 * sooner. On a database clock without daylight saving the two agree to the
 * microsecond; across a shift they can differ by the shift.
 */
const TIME_RULE_DUE_AT = sql`least(a.at + ${IDLE_DAYS},
  CASE WHEN ${LIMITS_REACHED} AND ${QUIET_RULE_STATES}
    THEN a.at + ${QUIET_DAYS} END)`;

/**
 * The states a time rule judges a task in: the ones it sets one aside from,
 * and recovery_required, which it closes from (closeAtomic's four). One
 * settling (pausing, stopping, resuming) is taken once it is in one.
 */
const TIME_RULE_STATES = sql`s.admission_state IN
  ('active', 'paused', 'stopped', 'recovery_required')`;

/**
 * A task's time rules, on the database clock, over sessions `s`
 * joined to their turns as `a` (`turnClock`): no activity for the idle
 * days of its closing rules, or for the quiet days once its turns or their
 * working hours reached its limits; only the idle days for one waiting on a
 * recovery decision. Never while a turn is queued or running, but for input
 * that waits on that decision.
 * A session without closing rules is no task and is never due.
 */
const TIME_RULE_DUE = sql`
  s.task_closing IS NOT NULL
  AND s.task_closed_reason IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM turns q
    WHERE q.session_id = s.id AND (q.status = 'running'
      OR (q.status = 'queued' AND s.admission_state <> 'recovery_required')))
  AND (a.at <= now() - ${IDLE_DAYS}
    OR (a.at <= now() - ${QUIET_DAYS} AND ${LIMITS_REACHED}
      AND ${QUIET_RULE_STATES}))`;

/**
 * What TIME_RULE_DUE asks of task `s`'s own row, before any of its turns is
 * read: its last activity (turnClock) is never before its creation or its
 * last turn, so one due has both as old as its idle days, or as its quiet
 * days if it has limits to reach and waits on no recovery decision. A pass
 * reads the turns of those alone, not of every open task.
 */
const TIME_RULE_MAY_BE_DUE = sql`(
  greatest(s.created_at, s.last_turn_at) <= now() - ${IDLE_DAYS}
  OR (greatest(s.created_at, s.last_turn_at) <= now() - ${QUIET_DAYS}
    AND ${QUIET_RULE_STATES}
    AND coalesce(s.task_interpretation -> 'limits' ->> 'turns',
      s.task_interpretation -> 'limits' ->> 'hours') IS NOT NULL))`;

/**
 * A session's last activity, its turns, and the time they ran. Activity is
 * its creation, a turn queued, started, ended or decided on by a person
 * after its execution went (none a rest set aside), a request of it answered,
 * and what its surface counts of its threads of `threads` (threadActivityAt:
 * the open ones for the time rules, any for the cleanup). Turns and
 * answers are written under the session's lock; what comes into a thread is
 * not, so one committed and still there, and still recent enough, when the
 * close reads under the lock is seen; one after may meet a task closing or
 * closed (or still active, if a later check refuses the close).
 */
export const turnClock = (
  close: SessionCloseParticipation,
  threads: ThreadScope,
) => sql`
  CROSS JOIN LATERAL (
    SELECT
      greatest(s.created_at, s.last_turn_at,
        max(greatest(t.created_at, t.started_at, t.ended_at,
          CASE WHEN t.terminal_reason IN ('operator_abandoned', 'operator_confirmed')
            THEN (t.result_json #>> '{operator_decision,decided_at}')::timestamptz END)),
        (SELECT max(p.answered_at) FROM pending_requests p
          WHERE p.session_id = s.id)${sql.join(
            close.threadActivityAt("s", threads).map((at) => sql`, ${at}`),
          )}) AS at,
      count(t.id) AS turns,
      coalesce(sum(t.ended_at - t.started_at), interval '0') AS worked
    FROM turns t WHERE t.session_id = s.id AND ${ownTurn(sql.raw("t"))}) a`;

/**
 * A task left to a recovery decision its time rules, read under its lock,
 * close as abandoned. Any other they set aside (setAside).
 */
async function timeRuleReason(
  tx: Database,
  sessionId: string,
  close: SessionCloseParticipation,
): Promise<TaskClosedReason> {
  const due = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT s.id FROM ${sessions} s ${turnClock(close, "open")}
      WHERE s.id = ${sessionId}::uuid
        AND s.admission_state = 'recovery_required' AND ${TIME_RULE_DUE}`),
  );
  if (due.length === 0) throw notDue.abort();
  return "abandoned";
}

/**
 * The owner's close (closeAtomic) of a task with its closed reason in the
 * same transaction, on whatever revision the session is at. With no
 * principal it closes under the session owner's partition, as the system.
 */
async function closeTask(
  db: Database,
  input: {
    principal: Principal | null;
    sessionId: string;
    reason:
      | TaskClosedReason
      | ((tx: Database, sessionId: string) => Promise<TaskClosedReason>);
    by?: typeof PULL_REQUEST_EVENT | typeof IDLE_RULE;
  },
  work: ClosedWorkParticipation,
): Promise<TaskCloseOutcome> {
  const sessionId = input.sessionId.toLowerCase();
  for (let attempt = 1; ; attempt++) {
    const [row] = await db
      .select({
        ownerId: sessions.ownerId,
        revision: sessions.revision,
        taskClosing: sessions.taskClosing,
      })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    if (!row) return "not_found";
    if (row.taskClosing === null) return "not_task";
    let result: Awaited<ReturnType<typeof closeAtomic>>;
    try {
      result = await closeAtomic(db, {
        principal: input.principal ?? { ownerId: row.ownerId },
        sessionId,
        idempotencyKey: randomUUID(),
        // closeAtomic stores the reason's own hash once it is judged.
        payloadHash:
          typeof input.reason === "function"
            ? "task_close"
            : taskClosePayloadHash(input.reason),
        expectedRevision: row.revision,
        reason: null,
        now: new Date(),
        ...(input.by === undefined ? {} : { by: input.by }),
        work,
        taskClosedReason: input.reason,
      });
    } catch (error) {
      if (notDue.caught(error)) return "refused";
      throw error;
    }
    switch (result.outcome) {
      case "accepted":
        if (result.into === undefined) {
          throw new Error("close accepted without its admission state");
        }
        return result.into;
      case "revision_conflict":
        if (attempt < REVISION_ATTEMPTS) continue;
        return "refused";
      case "rejected":
        // A session gone (no row) is not_found above, not closed work.
        return sessionWorkClosed(result.admissionState)
          ? "already_closed"
          : "refused";
      case "not_found":
        return "not_found";
      case "actor_inactive":
      case "view_only":
        return "not_permitted";
      case "replayed":
      case "conflict":
        // A fresh key each time: nothing to replay or conflict with.
        throw new Error(`unexpected close outcome ${result.outcome}`);
      default:
        return "refused";
    }
  }
}

type LockedSession = NonNullable<
  Awaited<ReturnType<typeof lockSessionForControl>>
>;

/** Whether nothing is lost if the session's workspace goes (TimeRuleFacts). */
export async function restorable(
  tx: Database,
  session: LockedSession,
): Promise<boolean> {
  switch (session.admissionState) {
    case "active":
      return activeRestorable(tx, session);
    case "stopped":
      return resumableFromStopped(tx, session);
    default:
      return true;
  }
}

/**
 * Judges task `sessionId` on its time rules under its lock, on the same
 * reckoning as the pass, and sets it aside when that is the verdict: the
 * mark alone, on the database clock, and the system's record on its stream.
 * Nothing else changes: not its admission, revision or updated_at (a
 * stopped session's volume clock), its queued input, its links or its lease.
 */
async function setAside(
  db: Database,
  sessionId: string,
  close: SessionCloseParticipation,
) {
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const session = await lockSessionForControl(tx, { sessionId, attempt });
    if (!session) return "hold";
    const [clock] = rowsOf<Pick<TimeRuleFacts, "due" | "turn">>(
      await tx.execute(sql`
        SELECT
          -- The rule that came due first, as the detail's estimate names it.
          CASE WHEN a.at <= now() - ${QUIET_DAYS} AND ${LIMITS_REACHED}
              AND ${QUIET_RULE_STATES}
              AND (s.task_closing ->> 'quietAfterLimitDays')::int
                < (s.task_closing ->> 'idleDays')::int THEN 'quiet'
            WHEN a.at <= now() - ${IDLE_DAYS} THEN 'idle'
            ELSE 'none' END AS due,
          CASE WHEN EXISTS (SELECT 1 FROM turns q
              WHERE q.session_id = s.id AND q.status = 'running') THEN 'running'
            WHEN EXISTS (SELECT 1 FROM turns q
              WHERE q.session_id = s.id AND q.status = 'queued') THEN 'queued'
            ELSE 'none' END AS turn
        FROM ${sessions} s ${turnClock(close, "open")}
        WHERE s.id = ${sessionId}::uuid AND s.task_closing IS NOT NULL`),
    );
    const verdict = timeRuleVerdict({
      task: clock !== undefined && session.taskClosedReason === null,
      admissionState: session.admissionState,
      due: clock?.due ?? "none",
      turn: clock?.turn ?? "none",
      bound: session.executionId !== null || session.podId !== null,
      restorable: await restorable(tx, session),
      dormant: session.dormantSince !== null,
    });
    if (verdict !== "set_aside") return verdict;
    await tx
      .update(sessions)
      .set({ dormantSince: sql`now()` })
      .where(eq(sessions.id, sessionId));
    await recordEvent(tx, {
      sessionId,
      type: "system",
      payload: {
        type: "system",
        subtype: TASK_DORMANT_SUBTYPE,
        rule: clock?.due === "quiet" ? "quiet_after_limit" : "idle",
        actor: { kind: "system", by: IDLE_RULE },
      },
      turnRowId: null,
      now: await dbNow(tx),
    });
    return verdict;
  });
}

/**
 * The task closes, with the part of the surface a task's threads are on.
 * Refused without it, before any statement.
 */
export function createPostgresTaskCloses(
  db: Database,
  close: SessionCloseParticipation,
): TaskCloses {
  refuseCloseWithoutSurface(close);
  // Where the next pass goes on from, so tasks closeAtomic keeps refusing
  // never hold the ones after them out of every pass.
  let after: string | null = null;
  return {
    close(input: {
      principal: Principal;
      sessionId: string;
      reason: RequesterCloseReason;
    }) {
      return closeTask(db, input, close);
    },

    async closeOnPullRequests(limit) {
      // Driven by the pull requests that settled: few next to the sessions.
      // The states listed are the ones closeAtomic closes a task from.
      // Candidates only: each close judges its reason again under its lock.
      const due = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT s.id
          FROM ${sessions} s
          JOIN session_outcomes o ON o.session_id = s.id
            AND o.type = 'github_pull_request'
          WHERE s.task_closed_reason IS NULL
            AND s.admission_state IN
              ('active', 'paused', 'stopped', 'recovery_required')
            AND (s.task_closing ->> 'eventRules')::boolean
            AND NOT ${sessionHidden("s")}
            AND NOT ${close.hasOpenWait("s")}
            AND (${after}::uuid IS NULL OR s.id > ${after}::uuid)
          GROUP BY s.id
          HAVING bool_or(o.state = 'merged' AND ${settledAsTask(close)})
            OR (bool_or(o.state = 'closed' AND ${settledAsTask(close)})
              AND NOT bool_or(o.state = 'open'))
          ORDER BY s.id
          LIMIT ${limit}`),
      );
      after = due.length < limit ? null : (due.at(-1)?.id ?? null);
      let closed = 0;
      let failure: unknown;
      // One session failing leaves the others to close; the pass reports it.
      for (const row of due) {
        try {
          const outcome = await closeTask(
            db,
            {
              principal: null,
              sessionId: row.id,
              reason: (tx, id) => pullRequestReason(tx, id, close),
              by: PULL_REQUEST_EVENT,
            },
            close,
          );
          if (outcome === "closing" || outcome === "closed") closed += 1;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      return closed;
    },

    async applyTimeRules(limit) {
      // The sweep is made anew each pass (reconcileOnce) and a pass child
      // can be replaced, so no cursor carries over: a random order keeps
      // tasks the rules keep leaving from holding the others out of every
      // pass.
      const due = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT s.id FROM ${sessions} s ${turnClock(close, "open")}
          WHERE ${TIME_RULE_STATES}
            AND ${TIME_RULE_MAY_BE_DUE}
            AND ${TIME_RULE_DUE}
            AND (s.dormant_since IS NULL
              OR s.admission_state = 'recovery_required')
            AND NOT ${sessionHidden("s")}
          ORDER BY random()
          LIMIT ${limit}`),
      );
      const applied: TaskTimeRulesApplied = { dormant: 0, closed: 0, held: 0 };
      let failure: unknown;
      for (const row of due) {
        try {
          const verdict = await setAside(db, row.id, close);
          if (verdict === "set_aside") applied.dormant += 1;
          if (verdict === "unrestorable") applied.held += 1;
          if (verdict !== "close") continue;
          const outcome = await closeTask(
            db,
            {
              principal: null,
              sessionId: row.id,
              reason: (tx, id) => timeRuleReason(tx, id, close),
              by: IDLE_RULE,
            },
            close,
          );
          if (outcome === "closing" || outcome === "closed")
            applied.closed += 1;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      return applied;
    },
  };
}

const asDate = (value: Date | string): Date =>
  value instanceof Date ? value : new Date(value);

/**
 * The session detail's `task`: its closing rules, how near its time rules
 * are on the pass's own bounds (TIME_RULE_DUE_AT), since when they set it
 * aside, and why and by whom it closed. Null for a session that is no task, or none at all.
 */
export async function readSessionTask(
  db: Database,
  sessionId: string,
  close: SessionCloseParticipation,
): Promise<SessionTask | null> {
  const [row] = rowsOf<{
    closing: unknown;
    interpretation: unknown;
    admission: string;
    reason: string | null;
    closed_at: Date | string | null;
    at: Date | string;
    turns: number | string;
    worked_ms: number | string;
    reached: boolean;
    due_at: Date | string | null;
    quiet_first: boolean;
    dormant_since: Date | string | null;
  }>(
    await db.execute(sql`
      SELECT s.task_closing AS closing,
        s.task_interpretation AS interpretation,
        s.admission_state AS admission,
        s.task_closed_reason AS reason,
        s.task_closed_at AS closed_at,
        a.at, a.turns,
        greatest(0, floor(extract(epoch FROM a.worked) * 1000)) AS worked_ms,
        coalesce(${LIMITS_REACHED}, false) AS reached,
        CASE WHEN s.task_closed_reason IS NULL AND ${TIME_RULE_STATES}
            AND (s.dormant_since IS NULL
              OR s.admission_state = 'recovery_required')
          THEN ${TIME_RULE_DUE_AT} END AS due_at,
        CASE WHEN s.admission_state NOT IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})
          THEN s.dormant_since END AS dormant_since,
        (s.task_closing ->> 'quietAfterLimitDays')::int
          < (s.task_closing ->> 'idleDays')::int
          AND ${QUIET_RULE_STATES} AS quiet_first
      FROM ${sessions} s ${turnClock(close, "open")}
      WHERE s.id = ${sessionId}::uuid AND s.task_closing IS NOT NULL`),
  );
  if (!row) return null;
  const closing = taskClosingSchema.parse(row.closing);
  const limits =
    taskInterpretationSchema.nullable().parse(row.interpretation)?.limits ??
    null;
  const reason = taskClosedReasonSchema.nullable().parse(row.reason);
  return {
    closing: {
      event_rules: closing.eventRules,
      idle_days: closing.idleDays,
      quiet_after_limit_days: closing.quietAfterLimitDays,
    },
    limits,
    turns: Number(row.turns),
    worked_ms: Number(row.worked_ms),
    limits_reached: row.reached,
    last_activity_at: asDate(row.at).toISOString(),
    estimated_close_at:
      row.due_at === null ? null : asDate(row.due_at).toISOString(),
    estimated_close_rule:
      row.due_at === null
        ? null
        : row.reached && row.quiet_first
          ? "quiet_after_limit"
          : "idle",
    dormant_since:
      row.dormant_since === null
        ? null
        : asDate(row.dormant_since).toISOString(),
    closed_reason: reason,
    // A person's close through the API gives no reason; who closed it is told
    // all the same.
    closed_by:
      reason === null && row.admission !== "closed"
        ? null
        : await closedBy(db, sessionId),
    closed_at:
      row.closed_at === null ? null : asDate(row.closed_at).toISOString(),
  };
}

/** Those of the sessions `ids` their pull request's merge closed. */
export async function closedByMerge(
  db: Database,
  ids: string[],
): Promise<Set<string>> {
  const rows = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        inArray(sessions.id, ids),
        eq(sessions.admissionState, "closed"),
        eq(sessions.taskClosedReason, "completed"),
        sql`EXISTS (SELECT 1 FROM ${events} e
          WHERE e.session_id = ${sessions.id} AND e.type = 'status'
            AND e.source_sequence IS NULL
            AND e.payload -> 'actor' ->> 'by' = ${PULL_REQUEST_EVENT})`,
      ),
    );
  return new Set(rows.map(({ id }) => id));
}

/**
 * Who the status event of the task's close names, by kind. An event moved
 * to the archive, or one from before closes named anyone, says nothing.
 */
async function closedBy(
  db: Database,
  sessionId: string,
): Promise<TaskClosedBy | null> {
  const [close] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.sessionId, sessionId),
        eq(events.type, "status"),
        // Written by the server, not a worker's stream (source_sequence).
        isNull(events.sourceSequence),
        sql`${events.payload} ->> 'admission_state' IN (${sqlLiterals(CLOSING_ADMISSION_STATES)})`,
        sql`(${events.payload} -> 'actor' ->> 'by' IN (${IDLE_RULE}, ${PULL_REQUEST_EVENT}, ${OPERATOR_CLI})
          OR jsonb_typeof(${events.payload} -> 'actor' -> 'owner_id') = 'string'
          OR ${events.payload} ->> 'closed_by' = ${STOP_BEFORE_START})`,
      ),
    )
    .orderBy(desc(events.id))
    .limit(1);
  const payload = close?.payload as
    | {
        actor?: { by?: unknown; owner_id?: unknown };
        closed_by?: unknown;
      }
    | undefined;
  const by = payload?.actor?.by;
  if (by === IDLE_RULE) return "idle_rule";
  if (by === PULL_REQUEST_EVENT) return "pull_request_event";
  if (by === OPERATOR_CLI) return "operator";
  if (typeof payload?.actor?.owner_id === "string") return "requester";
  if (payload?.closed_by === STOP_BEFORE_START) return "requester";
  return null;
}
