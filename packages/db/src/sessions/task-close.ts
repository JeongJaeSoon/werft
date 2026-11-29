import { randomUUID } from "node:crypto";
import {
  type SessionTask,
  type TaskClosedBy,
  type TaskClosedReason,
  taskClosedReasonSchema,
  taskClosingSchema,
  taskInterpretationSchema,
} from "@werft-ai/contracts";
import type {
  Principal,
  RequesterCloseReason,
  TaskCloseOutcome,
  TaskCloses,
} from "@werft-ai/platform";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { sessionWorkClosed } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { events, sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  closeAtomic,
  IDLE_RULE,
  OPERATOR_CLI,
  PULL_REQUEST_EVENT,
  taskClosePayloadHash,
} from "./close-control.ts";
import { STOP_BEFORE_START } from "./stop-control.ts";

// A session that moves between the read and the close is read again.
const REVISION_ATTEMPTS = 3;

/** A task its pull requests or its time rules, read under its lock, no longer close. */
class NotDue extends Error {}

/**
 * The reason a task's pull requests close it with: any merged since it
 * became a task (SETTLED_AS_TASK), completed; else one closed since then
 * with none open, cancelled. Read under the session's lock,
 * which saving a pull request takes first too, so one saved before the close
 * is seen. The rows are not locked: a refresh holds its row while it waits
 * on the session (queueAchievementJudgment), and one not committed yet
 * settles after the close. Its event rules are read again there too: a hand-off
 * taken back after the pass chose it is no task any more.
 */
async function pullRequestReason(
  tx: Database,
  sessionId: string,
): Promise<TaskClosedReason> {
  const [rules] = await tx
    .select({
      on: sql<
        boolean | null
      >`(${sessions.taskClosing} ->> 'eventRules')::boolean`,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (rules?.on !== true) throw new NotDue();
  const prs = rowsOf<{ state: string; since: boolean }>(
    await tx.execute(sql`
      SELECT o.state, ${SETTLED_AS_TASK} AS since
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
  throw new NotDue();
}

/**
 * Whether pull request `o` of session `s` settled as its task's: any of a
 * task opened as one (it has an interpretation); of a standalone session
 * handed to from a DM (v1-b/DM3), one merged or closed on GitHub at or
 * after its first primary link, the hand-off; with no link, any. An open
 * one still holds a cancel back, whenever it was opened.
 */
const SETTLED_AS_TASK = sql`(
  s.task_interpretation IS NOT NULL
  OR NOT EXISTS (SELECT 1 FROM session_links fl
    WHERE fl.session_id = s.id AND fl.role = 'primary')
  OR CASE o.state
      WHEN 'merged' THEN coalesce(o.merged_at, o.state_changed_at)
      -- No close time on a closed one: a reopen not refreshed yet.
      WHEN 'closed' THEN o.closed_at
      ELSE o.state_changed_at
    END >= (SELECT min(fl.created_at) FROM session_links fl
      WHERE fl.session_id = s.id AND fl.role = 'primary'))`;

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
 * The states a time rule closes a task from: closeAtomic's. One settling
 * (pausing, stopping, resuming) is taken once it is in one.
 */
const TIME_RULE_STATES = sql`s.admission_state IN
  ('active', 'paused', 'stopped', 'recovery_required')`;

/**
 * A task's time rules (v1-b/C2), on the database clock, over sessions `s`
 * joined to their turns as `a` (`TURN_CLOCK`): no activity for the idle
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
 * A session's last activity, its turns, and the time they ran. Activity is
 * its creation, a turn queued, started or ended, a request of it answered,
 * an input taken into its thread's topic (a reply held for M1's judgment is
 * one before it is a turn, bound-replies.ts), and a post of its thread the
 * inbox took in, not a bot's: whatever M1 judges it, and whether or not the
 * inbox handed it on yet (a reply the buffer let go of waits there for its
 * retry). Dropped events and edits or deletes keep no thread. Through
 * its open link only: one closes after its session does. Turns and answers
 * are written under the session's lock; posts and events are not, so one
 * committed and still there, and still recent enough, when the close reads
 * under the lock is seen; one after may meet a task closing or closed (or
 * still active, if a later check refuses the close).
 */
const TURN_CLOCK = sql`
  CROSS JOIN LATERAL (
    SELECT
      greatest(s.created_at, s.last_turn_at,
        max(greatest(t.created_at, t.started_at, t.ended_at)),
        (SELECT max(p.answered_at) FROM pending_requests p
          WHERE p.session_id = s.id),
        (SELECT max(i.received_at) FROM session_links l
          JOIN slack_installations si ON si.id = l.installation_id
          JOIN conversation_topics tp ON tp.agent_id = l.agent_id
            AND tp.slack_team_id = si.team_id
            AND tp.slack_channel_id = l.channel_id
            AND tp.slack_thread_ts = l.thread_id
          JOIN conversation_inputs i ON i.topic_id = tp.id
          WHERE l.session_id = s.id AND l.closed_at IS NULL),
        (SELECT max(e.received_at) FROM session_links l
          JOIN slack_installations si ON si.id = l.installation_id
          JOIN slack_apps sa ON sa.app_id = si.app_id
          JOIN slack_inbound_events e ON e.team_id = si.team_id
            AND e.from_bot IS NOT TRUE
            AND e.conversation_key =
              sa.id::text || ':' || l.channel_id || ':' || l.thread_id
          WHERE l.session_id = s.id AND l.closed_at IS NULL)) AS at,
      count(t.id) AS turns,
      coalesce(sum(t.ended_at - t.started_at), interval '0') AS worked
    FROM turns t WHERE t.session_id = s.id) a`;

/** A task its time rules, read under its lock, close as abandoned. */
async function timeRuleReason(
  tx: Database,
  sessionId: string,
): Promise<TaskClosedReason> {
  const due = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT s.id FROM ${sessions} s ${TURN_CLOCK}
      WHERE s.id = ${sessionId}::uuid AND ${TIME_RULE_DUE}`),
  );
  if (due.length === 0) throw new NotDue();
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
    reason: TaskClosedReason | typeof pullRequestReason | typeof timeRuleReason;
    by?: typeof PULL_REQUEST_EVENT | typeof IDLE_RULE;
  },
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
        taskClosedReason: input.reason,
      });
    } catch (error) {
      if (error instanceof NotDue) return "refused";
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
      case "replayed":
      case "conflict":
        // A fresh key each time: nothing to replay or conflict with.
        throw new Error(`unexpected close outcome ${result.outcome}`);
      default:
        return "refused";
    }
  }
}

export function createPostgresTaskCloses(db: Database): TaskCloses {
  // Where the next pass goes on from, so tasks closeAtomic keeps refusing
  // never hold the ones after them out of every pass.
  let after: string | null = null;
  return {
    close(input: {
      principal: Principal;
      sessionId: string;
      reason: RequesterCloseReason;
    }) {
      return closeTask(db, input);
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
            AND (${after}::uuid IS NULL OR s.id > ${after}::uuid)
          GROUP BY s.id
          HAVING bool_or(o.state = 'merged' AND ${SETTLED_AS_TASK})
            OR (bool_or(o.state = 'closed' AND ${SETTLED_AS_TASK})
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
          const outcome = await closeTask(db, {
            principal: null,
            sessionId: row.id,
            reason: pullRequestReason,
            by: PULL_REQUEST_EVENT,
          });
          if (outcome === "closing" || outcome === "closed") closed += 1;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      return closed;
    },

    async closeOnTimeRules(limit) {
      // The sweep is made anew each pass (reconcileOnce) and a pass child
      // can be replaced, so no cursor carries over: a random order keeps
      // tasks the close keeps refusing from holding the others out of every
      // pass.
      const due = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT s.id FROM ${sessions} s ${TURN_CLOCK}
          WHERE ${TIME_RULE_STATES}
            AND ${TIME_RULE_DUE}
          ORDER BY random()
          LIMIT ${limit}`),
      );
      let closed = 0;
      let failure: unknown;
      for (const row of due) {
        try {
          const outcome = await closeTask(db, {
            principal: null,
            sessionId: row.id,
            reason: timeRuleReason,
            by: IDLE_RULE,
          });
          if (outcome === "closing" || outcome === "closed") closed += 1;
        } catch (error) {
          failure ??= error;
        }
      }
      if (failure !== undefined) throw failure;
      return closed;
    },
  };
}

const asDate = (value: Date | string): Date =>
  value instanceof Date ? value : new Date(value);

/**
 * The session detail's `task`: its closing rules, how near its time rules
 * are on the close's own bounds (TIME_RULE_DUE_AT), and why and
 * by whom it closed. Null for a session that is no task, or none at all.
 */
export async function readSessionTask(
  db: Database,
  sessionId: string,
): Promise<SessionTask | null> {
  const [row] = rowsOf<{
    closing: unknown;
    interpretation: unknown;
    reason: string | null;
    at: Date | string;
    turns: number | string;
    worked_ms: number | string;
    reached: boolean;
    due_at: Date | string | null;
    quiet_first: boolean;
  }>(
    await db.execute(sql`
      SELECT s.task_closing AS closing,
        s.task_interpretation AS interpretation,
        s.task_closed_reason AS reason,
        a.at, a.turns,
        greatest(0, floor(extract(epoch FROM a.worked) * 1000)) AS worked_ms,
        coalesce(${LIMITS_REACHED}, false) AS reached,
        CASE WHEN s.task_closed_reason IS NULL AND ${TIME_RULE_STATES}
          THEN ${TIME_RULE_DUE_AT} END AS due_at,
        (s.task_closing ->> 'quietAfterLimitDays')::int
          < (s.task_closing ->> 'idleDays')::int
          AND ${QUIET_RULE_STATES} AS quiet_first
      FROM ${sessions} s ${TURN_CLOCK}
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
    closed_reason: reason,
    closed_by: reason === null ? null : await closedBy(db, sessionId),
  };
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
        sql`${events.payload} ->> 'admission_state' IN ('closing', 'closed')`,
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
