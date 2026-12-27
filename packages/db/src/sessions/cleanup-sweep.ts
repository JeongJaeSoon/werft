import { randomUUID } from "node:crypto";
import type { SESSION_CLEANUP_DEFERRED_REASON_VALUES } from "@werft-ai/contracts";
import {
  SESSION_CLEANUP_NOTICE_DAYS,
  SESSION_CLEANUP_RESTORE_DAYS,
  SESSION_CLEANUP_RUN_EVERY_MS,
  SESSION_CLEANUPS_PER_RUN,
  type SessionCleanup,
  type SessionCleanupApplied,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { pushRequestUndecided } from "../action/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { TxSignal } from "../tx-abort.ts";
import { sessionHiddenByAdmin } from "./cleanup-hidden.ts";
import { cleanupKeep } from "./cleanup-keep.ts";
import {
  type CleanupFacts,
  type CleanupKeep,
  cleanupVerdict,
} from "./cleanup-verdict.ts";
import { closeAtomic, INACTIVE_CLEANUP } from "./close-control.ts";
import {
  refuseCloseWithoutSurface,
  type SessionCloseParticipation,
} from "./close-participation.ts";
import { lockSessionForControl } from "./control-locks.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { restorable, turnClock } from "./task-close.ts";

/** The receipt of a session deleted as long unused. */
export const DELETE_INACTIVE_SESSION = "delete_inactive_session";

/** The receipt of a deleted session put back as its restore days ran out. */
export const DEFER_INACTIVE_SESSION = "defer_inactive_session";

type DeferredReason = (typeof SESSION_CLEANUP_DEFERRED_REASON_VALUES)[number];

/**
 * The part a surface has in the cleanup: telling a session's thread it is
 * about to go, and saying what became of that line.
 */
export type SessionCleanupNotices = {
  /**
   * An emergency stop keeps the session's thread from being told for now: its
   * notice waits for the stop to end, and so does its deletion.
   */
  held(tx: Database, sessionId: string): Promise<boolean>;
  /**
   * Queues the line for the session's thread in the caller's transaction,
   * keyed by `noticeId`; false for a session with no thread to tell.
   */
  tell(
    tx: Database,
    notice: {
      sessionId: string;
      noticeId: string;
      task: boolean;
      idleDays: number;
      deleteAfter: Date;
    },
  ): Promise<boolean>;
  /**
   * Queues the line telling the session's thread its cleanup was put off, a
   * decision being still open, in the caller's transaction; one per notice.
   * False for a session with no thread to tell.
   */
  deferred(
    tx: Database,
    notice: { sessionId: string; noticeId: string; task: boolean },
  ): Promise<boolean>;
  /** The session is deleted: what shows its words elsewhere is to drop them. */
  deleted(tx: Database, sessionId: string): Promise<void>;
  /**
   * What became of the line of the notice `noticeId` names, as SQL: 'sent',
   * 'stopped' once an emergency stop ended it, 'failed' once it can no longer
   * go for any other reason, null while it still may.
   */
  outcome(noticeId: SQL): SQL;
};

/** For an installation no surface takes part in: no thread to tell. */
export const cleanupWithoutSurface: SessionCleanupNotices = {
  async held() {
    return false;
  },
  async tell() {
    return false;
  },
  async deferred() {
    return false;
  },
  async deleted() {},
  outcome() {
    return sql`'failed'`;
  },
};

// The sessions one run reads for a notice due, and the notices not yet due it
// reads for one to let go: more than it acts on, as most read are left.
const READ_PER_RUN = SESSION_CLEANUPS_PER_RUN * 5;

/**
 * Whether the cleanup has not run for a day, as SQL. Its notices and restore
 * days then start over: a restored database has the times of its backup, and
 * they would run out with nobody told since.
 */
export const cleanupLapsed = sql`EXISTS (SELECT 1 FROM session_cleanup_sweep w
  WHERE w.last_run_at < now() - interval '1 day')`;

// A session that moves between the read and the close is read again.
const REVISION_ATTEMPTS = 3;

const CLOSE_PAYLOAD = "inactive_cleanup_close";

type Outcome = Exclude<keyof SessionCleanupApplied, "periodDays" | "failed">;

/** A deleted session, read under its lock, that is not to be closed now. */
const notDue = new TxSignal<"waiting" | null>("not_due");

type Judged = CleanupFacts & { id: string; task: boolean; idleDays: number };

/**
 * What the cleanup reads of the sessions `which` picks (over the session `s`
 * and its cleanup row `c`), on the database clock: the one reckoning the
 * scans and the judgement under a session's lock share. A restored session
 * counts as used when it was restored.
 */
async function judge(
  tx: Database,
  close: SessionCloseParticipation,
  periodDays: number,
  which: SQL,
): Promise<Judged[]> {
  const noticeDays = Math.max(periodDays - SESSION_CLEANUP_NOTICE_DAYS, 0);
  const rows = rowsOf<{
    id: string;
    task: boolean;
    state: CleanupFacts["state"];
    notice_due: boolean;
    delete_due: boolean;
    used_since_notice: boolean;
    notice_settled: boolean;
    delete_after_passed: boolean;
    keep: CleanupKeep;
    idle_days: number;
  }>(
    await tx.execute(sql`
      SELECT s.id, s.task_closing IS NOT NULL AS task,
        coalesce(c.state, 'none') AS state,
        u.at <= now() - make_interval(days => ${noticeDays}::int) AS notice_due,
        u.at <= now() - make_interval(days => ${periodDays}::int) AS delete_due,
        coalesce(a.at > c.last_used_at, false) AS used_since_notice,
        coalesce(c.slack_notice <> 'pending', false) AS notice_settled,
        coalesce(c.delete_after <= now(), false) AS delete_after_passed,
        ${cleanupKeep(close)} AS keep,
        floor(extract(epoch FROM now() - a.at) / 86400)::int AS idle_days
      FROM ${sessions} s ${turnClock(close, "any")}
      LEFT JOIN session_cleanups c ON c.session_id = s.id
      CROSS JOIN LATERAL (SELECT greatest(a.at, c.restored_at) AS at) u
      WHERE ${which}`),
  );
  return rows.map((row) => ({
    id: row.id,
    task: row.task,
    idleDays: Number(row.idle_days),
    on: periodDays > 0,
    state: row.state,
    noticeDue: row.notice_due,
    deleteDue: row.delete_due,
    usedSinceNotice: row.used_since_notice,
    noticeSettled: row.notice_settled,
    deleteAfterPassed: row.delete_after_passed,
    keep: row.keep,
  }));
}

const oneSession = (sessionId: string) => sql`s.id = ${sessionId}::uuid`;

/**
 * The decision still open that puts session `s` back when its restore days
 * run out, as SQL naming a reason, the first that holds; null for none.
 * Other keeps end by themselves and are waited on; a task waiting on a
 * recovery decision is closed by its time rules.
 */
const deferReason = sql`CASE
  WHEN ${pushRequestUndecided(sql`s.id`)} THEN 'push_request_undecided'
  WHEN s.task_closing IS NULL AND s.admission_state = 'recovery_required'
    THEN 'recovery_required'
  END`;

/**
 * `deferReason` as plain SQL text over a `sessions` row aliased `s`, for
 * statements written outside drizzle: a restore re-pins the sessions this
 * puts back. It carries no bound value, so it reads the same anywhere.
 */
export const SESSION_DEFER_REASON_SQL = (() => {
  const { sql: text, params } = new PgDialect().sqlToQuery(deferReason);
  if (params.length > 0) {
    throw new Error("the defer reason must bind no value");
  }
  return text;
})();

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * The cleanup of sessions long unused, with the part of the surface their
 * threads are on. Refused without the close's part, before any statement.
 */
export function createPostgresSessionCleanup(
  db: Database,
  close: SessionCloseParticipation,
  notices: SessionCleanupNotices,
): SessionCleanup {
  refuseCloseWithoutSurface(close);

  /**
   * Tells a session that came due, judged again under its lock: its row and
   * its thread's line in one transaction, so both are there or neither. The
   * session row is only locked, never written.
   */
  function tell(sessionId: string, periodDays: number) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      const [facts] = await judge(tx, close, periodDays, oneSession(sessionId));
      if (!facts) return null;
      const verdict = cleanupVerdict(facts);
      if (verdict === "wait") return "waiting" as const;
      if (verdict !== "notify") return null;
      if (await notices.held(tx, sessionId)) return "waiting" as const;
      if (!(await restorable(tx, session))) return "held" as const;
      const noticeId = randomUUID();
      // The last use is copied in SQL, at its full precision: a later read
      // compares against it to tell a use after the notice.
      const told = rowsOf(
        await tx.execute(sql`
          INSERT INTO session_cleanups AS c (session_id, workspace_id, state,
            notice_id, period_days, last_used_at, notified_at, slack_notice)
          SELECT s.id, s.workspace_id, 'notified', ${noticeId}::uuid,
            ${periodDays}::int, a.at, now(), 'pending'
          FROM ${sessions} s ${turnClock(close, "any")}
          WHERE s.id = ${sessionId}::uuid
          ON CONFLICT (session_id) DO UPDATE SET state = 'notified',
            notice_id = EXCLUDED.notice_id, period_days = EXCLUDED.period_days,
            last_used_at = EXCLUDED.last_used_at,
            notified_at = EXCLUDED.notified_at, slack_notice = 'pending',
            notice_settled_at = NULL, delete_after = NULL, deleted_at = NULL,
            purge_after = NULL, deferred_at = NULL, deferred_reason = NULL
          WHERE c.state = 'restored'
          RETURNING c.session_id`),
      );
      if (told.length === 0) return null;
      const now = await dbNow(tx);
      const hasThread = await notices.tell(tx, {
        sessionId,
        noticeId,
        task: facts.task,
        idleDays: Math.max(facts.idleDays, 1),
        deleteAfter: new Date(
          now.getTime() + SESSION_CLEANUP_NOTICE_DAYS * 86_400_000,
        ),
      });
      if (!hasThread) {
        // Told on the console's list alone: its days run from now.
        await tx.execute(sql`
          UPDATE session_cleanups SET slack_notice = 'no_thread',
            notice_settled_at = now(),
            delete_after = now()
              + make_interval(days => ${SESSION_CLEANUP_NOTICE_DAYS}::int)
          WHERE session_id = ${sessionId}::uuid`);
      }
      return "notified" as const;
    });
  }

  /**
   * Sees to a session told before, judged again under its lock: lets its
   * notice go, or deletes it. Deleted is the row's state and the receipt, in
   * one transaction; nothing of the session is closed or changed.
   */
  function seeToNotified(sessionId: string, periodDays: number) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      const [facts] = await judge(tx, close, periodDays, oneSession(sessionId));
      if (facts?.state !== "notified") return null;
      const verdict = cleanupVerdict(facts);
      if (verdict === "wait") return "waiting" as const;
      if (verdict === "release") {
        await tx.execute(sql`
          DELETE FROM session_cleanups
          WHERE session_id = ${sessionId}::uuid AND state = 'notified'`);
        return "released" as const;
      }
      if (verdict !== "delete") return null;
      if (!(await restorable(tx, session))) return "held" as const;
      const [row] = rowsOf<{
        last_used_at: Date | string;
        notified_at: Date | string;
        slack_notice: string;
        deleted_at: Date | string;
        purge_after: Date | string;
      }>(
        await tx.execute(sql`
          UPDATE session_cleanups SET state = 'deleted', deleted_at = now(),
            purge_after = now()
              + make_interval(days => ${SESSION_CLEANUP_RESTORE_DAYS}::int)
          WHERE session_id = ${sessionId}::uuid AND state = 'notified'
          RETURNING last_used_at, notified_at, slack_notice, deleted_at,
            purge_after`),
      );
      if (!row) return null;
      await notices.deleted(tx, sessionId);
      await insertSystemReceipt(tx, {
        id: randomUUID(),
        ownerId: session.ownerId,
        operation: DELETE_INACTIVE_SESSION,
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
        status: "succeeded",
        // Ids, times and counts only: no title, text or name.
        result: {
          by: INACTIVE_CLEANUP,
          period_days: periodDays,
          last_used_at: iso(row.last_used_at),
          notified_at: iso(row.notified_at),
          slack_notice: row.slack_notice,
          deleted_at: iso(row.deleted_at),
          purge_after: iso(row.purge_after),
          admission_state: session.admissionState,
        },
        requestId: null,
      });
      return "deleted" as const;
    });
  }

  /**
   * Puts back a deleted session whose restore days ran out with a decision
   * still open, judged again under its lock: its row restored as of now, so
   * a whole period runs again before it is told; its thread's line and the
   * receipt, in one transaction. The session row is only locked, never
   * written: open stays open, closed stays closed, and nothing of it goes.
   */
  function deferDeleted(sessionId: string) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      const [row] = rowsOf<{
        notice_id: string;
        task: boolean;
        reason: DeferredReason;
        deleted_at: Date | string;
        deferred_at: Date | string;
      }>(
        await tx.execute(sql`
          UPDATE session_cleanups c SET state = 'restored',
            restored_at = now(), restored_by_user_id = NULL,
            deferred_at = now(), deferred_reason = d.reason
          FROM (SELECT s.id, s.task_closing IS NOT NULL AS task,
              ${deferReason} AS reason
            FROM ${sessions} s WHERE s.id = ${sessionId}::uuid
              AND NOT ${sessionHiddenByAdmin(sql`s.id`)}) d
          WHERE c.session_id = d.id AND d.reason IS NOT NULL
            AND c.state = 'deleted' AND c.purge_after <= now()
          RETURNING c.notice_id, d.task, d.reason, c.deleted_at,
            c.deferred_at`),
      );
      if (!row) return null;
      const told = await notices.deferred(tx, {
        sessionId,
        noticeId: row.notice_id,
        task: row.task,
      });
      await insertSystemReceipt(tx, {
        id: randomUUID(),
        ownerId: session.ownerId,
        operation: DEFER_INACTIVE_SESSION,
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
        status: "succeeded",
        // Ids, times and the reason only: no title, text or name.
        result: {
          by: INACTIVE_CLEANUP,
          reason: row.reason,
          deleted_at: iso(row.deleted_at),
          deferred_at: iso(row.deferred_at),
          admission_state: session.admissionState,
          thread_told: told,
        },
        requestId: null,
      });
      return "deferred" as const;
    });
  }

  /**
   * Closes a deleted session whose restore days ran out, as the system, so
   * its purge finds it closed. Judged again under the close's lock: one
   * restored meanwhile is left, and one something keeps waits.
   */
  async function closeDeleted(sessionId: string) {
    for (let attempt = 1; ; attempt++) {
      const [row] = rowsOf<{ owner_id: string; revision: number }>(
        await db.execute(sql`
          SELECT s.owner_id, s.revision FROM ${sessions} s
          WHERE s.id = ${sessionId}::uuid`),
      );
      if (!row) return null;
      let result: Awaited<ReturnType<typeof closeAtomic>>;
      try {
        result = await closeAtomic(db, {
          principal: { ownerId: row.owner_id },
          sessionId,
          idempotencyKey: randomUUID(),
          payloadHash: CLOSE_PAYLOAD,
          expectedRevision: row.revision,
          reason: null,
          now: new Date(),
          by: INACTIVE_CLEANUP,
          async stillDue(tx) {
            const [due] = rowsOf<{ keep: CleanupKeep }>(
              await tx.execute(sql`
                SELECT ${cleanupKeep(close)} AS keep FROM ${sessions} s
                JOIN session_cleanups c ON c.session_id = s.id
                WHERE s.id = ${sessionId}::uuid AND c.state = 'deleted'
                  AND c.purge_after <= now()`),
            );
            if (!due) throw notDue.abort(null);
            if (due.keep !== "none") throw notDue.abort("waiting");
          },
        });
      } catch (error) {
        if (notDue.caught(error)) return error.value;
        throw error;
      }
      switch (result.outcome) {
        case "accepted":
          return "closed" as const;
        case "revision_conflict":
          if (attempt < REVISION_ATTEMPTS) continue;
          return "waiting" as const;
        case "rejected":
        case "not_found":
          return null;
        default:
          // No checkpoint to end on, a recovery decision, a legacy pod.
          return "held" as const;
      }
    }
  }

  return {
    async apply(periodDays, onFailure) {
      // As the table's check has it; 0 is off.
      if (
        periodDays !== 0 &&
        !(
          Number.isInteger(periodDays) &&
          periodDays >= 30 &&
          periodDays <= 3650
        )
      ) {
        throw new RangeError("the cleanup period is 0 or 30 to 3650 days");
      }
      const on = periodDays > 0;
      if (!on) {
        const [left] = rowsOf<{ some: boolean }>(
          await db.execute(sql`
            SELECT EXISTS (SELECT 1 FROM session_cleanups c
              WHERE c.state IN ('notified', 'deleted')) AS some`),
        );
        if (!left?.some) return null;
      }
      // One replica takes the hour; the row is not held while it works.
      const taken = await db.transaction(async (tx) => {
        await tx.execute(sql`
          DELETE FROM session_cleanups
          WHERE state IN ('notified', 'deleted') AND ${cleanupLapsed}`);
        return rowsOf(
          await tx.execute(sql`
            INSERT INTO session_cleanup_sweep AS w (id, last_run_at)
            VALUES (true, now())
            ON CONFLICT (id) DO UPDATE SET last_run_at = now()
            WHERE w.last_run_at <= now()
              - make_interval(secs => ${SESSION_CLEANUP_RUN_EVERY_MS / 1000}::int)
            RETURNING w.id`),
        );
      });
      if (taken.length === 0) return null;

      const applied: SessionCleanupApplied = {
        periodDays,
        notified: 0,
        released: 0,
        deleted: 0,
        closed: 0,
        deferred: 0,
        held: 0,
        waiting: 0,
        failed: 0,
      };
      // One session failing leaves the others their turn.
      const each = async (
        ids: readonly string[],
        act: (id: string) => Promise<Outcome | null>,
      ) => {
        for (const id of ids) {
          try {
            const outcome = await act(id);
            if (outcome !== null) applied[outcome] += 1;
          } catch (error) {
            applied.failed += 1;
            onFailure?.(error);
          }
        }
      };
      const idsOf = async (query: SQL) =>
        rowsOf<{ id: string }>(await db.execute(query)).map((row) => row.id);

      // A notice an emergency stop kept from its thread is let go: the session
      // is told anew, and its days start with that, once the stop is over.
      applied.released += rowsOf(
        await db.execute(sql`
          DELETE FROM session_cleanups c
          WHERE c.state = 'notified' AND c.slack_notice = 'pending'
            AND ${notices.outcome(sql`c.notice_id`)} = 'stopped'
          RETURNING c.session_id`),
      ).length;
      // A notice's days run from when its line was seen sent or seen not to
      // go, never from when it was queued; set once.
      await db.execute(sql`
        UPDATE session_cleanups c SET slack_notice = o.outcome,
          notice_settled_at = now(),
          delete_after = now()
            + make_interval(days => ${SESSION_CLEANUP_NOTICE_DAYS}::int)
        FROM (SELECT p.session_id, ${notices.outcome(sql`p.notice_id`)} AS outcome
          FROM session_cleanups p
          WHERE p.state = 'notified' AND p.slack_notice = 'pending') o
        WHERE c.session_id = o.session_id AND o.outcome IN ('sent', 'failed')
          AND c.state = 'notified' AND c.slack_notice = 'pending'`);

      if (on) {
        // The notices whose days ran out, in a random order so the ones kept
        // or held never hold the others out of every run.
        await each(
          await idsOf(sql`
            SELECT c.session_id AS id FROM session_cleanups c
            WHERE c.state = 'notified' AND c.delete_after <= now()
            ORDER BY random() LIMIT ${SESSION_CLEANUPS_PER_RUN}`),
          (id) => seeToNotified(id, periodDays),
        );
        // The ones not yet out, read for a use since or a longer period.
        const early = await judge(
          db,
          close,
          periodDays,
          sql`s.id IN (SELECT e.session_id FROM session_cleanups e
            WHERE e.state = 'notified'
              AND (e.delete_after IS NULL OR e.delete_after > now())
            ORDER BY random() LIMIT ${READ_PER_RUN})`,
        );
        await each(
          early
            .filter((facts) => cleanupVerdict(facts) === "release")
            .map((facts) => facts.id),
          (id) => seeToNotified(id, periodDays),
        );

        // The sessions with no notice, oldest first from where the last run
        // stopped: the cheap bound first, the clock on those alone.
        const noticeDays = periodDays - SESSION_CLEANUP_NOTICE_DAYS;
        const candidates = await idsOf(sql`
          SELECT s.id FROM ${sessions} s
          LEFT JOIN session_cleanups c ON c.session_id = s.id
          CROSS JOIN session_cleanup_sweep w
          WHERE (c.session_id IS NULL OR c.state = 'restored')
            AND s.created_at <= now() - make_interval(days => ${noticeDays}::int)
            AND coalesce(s.last_turn_at, s.created_at) <= now()
              - make_interval(days => ${noticeDays}::int)
            AND (w.after_id IS NULL
              OR (s.created_at, s.id) > (w.after_created_at, w.after_id))
          ORDER BY s.created_at, s.id LIMIT ${READ_PER_RUN}`);
        const read =
          candidates.length === 0
            ? []
            : await judge(
                db,
                close,
                periodDays,
                sql`s.id IN (${sql.join(
                  candidates.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})`,
              );
        const verdicts = new Map(
          read.map((facts) => [facts.id, cleanupVerdict(facts)]),
        );
        let last: string | null = null;
        for (const id of candidates) {
          if (applied.notified >= SESSION_CLEANUPS_PER_RUN) break;
          last = id;
          const verdict = verdicts.get(id);
          if (verdict === "wait") applied.waiting += 1;
          if (verdict === "notify") {
            await each([id], (one) => tell(one, periodDays));
          }
        }
        // Past the last session read; back to the start once all were.
        const readAll = last === (candidates.at(-1) ?? null);
        if (candidates.length < READ_PER_RUN && readAll) {
          await db.execute(sql`
            UPDATE session_cleanup_sweep
            SET after_created_at = NULL, after_id = NULL`);
        } else if (last !== null) {
          await db.execute(sql`
            UPDATE session_cleanup_sweep w
            SET after_created_at = s.created_at, after_id = s.id
            FROM ${sessions} s WHERE s.id = ${last}::uuid`);
        }
      } else {
        // Turned off: every notice is let go. Deleted ones go on to their purge.
        applied.released += rowsOf(
          await db.execute(sql`
            DELETE FROM session_cleanups WHERE state = 'notified'
            RETURNING session_id`),
        ).length;
      }

      // Before their close: one put back is closed by nothing, open or closed.
      await each(
        await idsOf(sql`
          SELECT c.session_id AS id FROM session_cleanups c
          JOIN ${sessions} s ON s.id = c.session_id
          WHERE c.state = 'deleted' AND c.purge_after <= now()
            AND ${deferReason} IS NOT NULL
          ORDER BY random() LIMIT ${SESSION_CLEANUPS_PER_RUN}`),
        deferDeleted,
      );
      await each(
        await idsOf(sql`
          SELECT c.session_id AS id FROM session_cleanups c
          JOIN ${sessions} s ON s.id = c.session_id
          WHERE c.state = 'deleted' AND c.purge_after <= now()
            AND s.admission_state NOT IN ('closing', 'closed')
          ORDER BY random() LIMIT ${SESSION_CLEANUPS_PER_RUN}`),
        closeDeleted,
      );
      return applied;
    },
  };
}
