import { randomUUID } from "node:crypto";
import {
  SESSION_CLEANUP_RUN_EVERY_MS,
  SESSION_CLEANUPS_PER_RUN,
  type SessionCleanup,
  type SessionCleanupApplied,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { transactionWithBindingRetry } from "../control-shared.ts";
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
import { bringBack, countFromNow, putAway } from "./put-away.ts";
import { insertSystemReceipt } from "./receipt-writes.ts";
import { restorable, turnClock } from "./task-close.ts";

/** The receipt of the booked deletion of a session long unused. */
export const DELETE_INACTIVE_SESSION = "delete_inactive_session";

/** The receipt of such a booking Werft let go of itself. */
export const DEFER_INACTIVE_SESSION = "defer_inactive_session";

/**
 * The part a surface has in the cleanup: telling a session's thread that it is
 * to be deleted, and keeping the booking among the hidden conversations.
 */
export type SessionCleanupNotices = {
  /**
   * Whether anybody hears that the session is to be deleted: its thread is
   * told, or an active person has it in their list and calls it off there.
   * One nobody hears of is not deleted for being unused.
   */
  heard(tx: Database, sessionId: string): Promise<boolean>;
  /**
   * An emergency stop keeps the session's thread from being told for now: its
   * deletion is not booked until the stop ends.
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
      idleDays: number;
      deleteAfter: Date;
    },
  ): Promise<boolean>;
  /** The deletion is booked: the session is out of sight from here on. */
  booked(tx: Database, sessionId: string): Promise<void>;
  /** The booking is let go: the session is in sight again. */
  letGo(tx: Database, sessionId: string): Promise<void>;
  /**
   * What became of the line of the notice `noticeId` names, as SQL: 'sent',
   * 'stopped' once an emergency stop ended it, 'failed' once it can no longer
   * go for any other reason, null while it still may.
   */
  outcome(noticeId: SQL): SQL;
};

// The sessions one run reads for one due: more than it acts on, as most read
// are left.
const READ_PER_RUN = SESSION_CLEANUPS_PER_RUN * 5;

/**
 * Whether the cleanup has not run for a day, as SQL. The days of its bookings
 * then start over: a restored database has the times of its backup, and they
 * would run out with nobody told since.
 */
export const cleanupLapsed = sql`EXISTS (SELECT 1 FROM session_cleanup_sweep w
  WHERE w.last_run_at < now() - interval '1 day')`;

/**
 * Gives every booked deletion of an unused session its days from now on, but
 * for one a person hid since, whose days were over by then (`daysOver`).
 */
export const startCleanupOver = (
  tx: Database,
  when = sql`true`,
): Promise<unknown> =>
  countFromNow(
    tx,
    sql`${when} AND NOT ${sessionHiddenByAdmin(sql`c.session_id`)}`,
  );

// A session that moves between the read and the close is read again.
const REVISION_ATTEMPTS = 3;

/** The days of the booking `c` are over, its thread told or not to be. */
const DUE = sql`(c.state = 'deleted' AND c.slack_notice <> 'pending'
  AND c.purge_after <= now())`;

const CLOSE_PAYLOAD = "inactive_cleanup_close";

type Outcome = Exclude<keyof SessionCleanupApplied, "periodDays" | "failed">;

/** A deleted session, read under its lock, that is not to be closed now. */
const notDue = new TxSignal<"waiting" | null>("not_due");

type Judged = CleanupFacts & { id: string; idleDays: number };

/**
 * What the cleanup reads of the sessions `which` picks (over the session `s`
 * and its cleanup row `c`), on the database clock: the one reckoning the
 * scans and the judgement under a session's lock share. One let go of counts
 * as used when it was.
 */
async function judge(
  tx: Database,
  close: SessionCloseParticipation,
  periodDays: number,
  which: SQL,
): Promise<Judged[]> {
  const rows = rowsOf<{
    id: string;
    state: CleanupFacts["state"];
    due: boolean;
    keep: CleanupKeep;
    idle_days: number;
  }>(
    await tx.execute(sql`
      SELECT s.id, coalesce(c.state, 'none') AS state,
        greatest(a.at, c.restored_at)
          <= now() - make_interval(days => ${periodDays}::int) AS due,
        ${cleanupKeep(close)} AS keep,
        floor(extract(epoch FROM now() - a.at) / 86400)::int AS idle_days
      FROM ${sessions} s ${turnClock(close, "any")}
      LEFT JOIN session_cleanups c ON c.session_id = s.id
      WHERE ${which}`),
  );
  return rows.map((row) => ({
    id: row.id,
    idleDays: Number(row.idle_days),
    on: periodDays > 0,
    state: row.state,
    due: row.due,
    keep: row.keep,
  }));
}

const oneSession = (sessionId: string) => sql`s.id = ${sessionId}::uuid`;

/**
 * The decision still open that puts session `s` back when its days
 * run out, as SQL naming its reason; null for none. Other keeps end by
 * themselves and are waited on; a task waiting on a recovery decision is
 * closed by its time rules.
 */
const deferReason = sql`CASE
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
   * Books the deletion of a session that came due, judged again under its
   * lock: its row, its place among the hidden ones, its thread's line and the
   * receipt in one transaction. The session row is only locked, never written:
   * nothing of it is closed or changed.
   */
  function book(sessionId: string, periodDays: number) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      const [facts] = await judge(tx, close, periodDays, oneSession(sessionId));
      if (!facts) return null;
      const verdict = cleanupVerdict(facts);
      if (verdict === "wait") return "waiting" as const;
      if (verdict !== "book") return null;
      if (await notices.held(tx, sessionId)) return "waiting" as const;
      if (!(await restorable(tx, session))) return "held" as const;
      if (!(await notices.heard(tx, sessionId))) return "held" as const;
      const noticeId = randomUUID();
      const row = await putAway(tx, {
        cause: "unused",
        sessionId,
        noticeId,
        periodDays,
        clock: turnClock(close, "any"),
      });
      if (!row) return null;
      const told = await notices.tell(tx, {
        sessionId,
        noticeId,
        idleDays: Math.max(facts.idleDays, 1),
        deleteAfter: new Date(row.purge_after),
      });
      // Told by the console's list alone: its days run from now.
      if (!told) {
        await countFromNow(
          tx,
          sql`c.session_id = ${sessionId}::uuid`,
          sql`'no_thread'`,
        );
      }
      await notices.booked(tx, sessionId);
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
          thread_told: told,
          deleted_at: iso(row.deleted_at),
          purge_after: iso(row.purge_after),
          admission_state: session.admissionState,
        },
        requestId: null,
      });
      return "booked" as const;
    });
  }

  /**
   * Lets go of a booking, judged again under the session's lock: for a
   * decision still open as its days ran out, for a line that an emergency
   * stop kept from its thread, once nobody hears of it any more, or where it
   * is not due by the period now, `{ periodDays }`. Its whole period runs
   * again.
   */
  function letGo(
    sessionId: string,
    why: "open_decision" | "stopped" | "unheard" | { periodDays: number },
  ) {
    return transactionWithBindingRetry(db, async (tx, attempt) => {
      const session = await lockSessionForControl(tx, { sessionId, attempt });
      if (!session) return null;
      if (why === "unheard" && (await notices.heard(tx, sessionId))) {
        return null;
      }
      if (typeof why === "object") {
        const { periodDays } = why;
        const [facts] = await judge(
          tx,
          close,
          periodDays,
          oneSession(sessionId),
        );
        if (!facts || (facts.on && facts.due)) return null;
      }
      const row = await bringBack(tx, {
        cause: "unused",
        sessionId,
        ...(typeof why === "object"
          ? { notDue: true }
          : why === "stopped"
            ? { userId: null }
            : why === "unheard"
              ? { unheard: true }
              : { deferred: deferReason }),
      });
      if (!row) return null;
      await notices.letGo(tx, sessionId);
      await insertSystemReceipt(tx, {
        id: randomUUID(),
        ownerId: session.ownerId,
        operation: DEFER_INACTIVE_SESSION,
        targetRef: { session_id: sessionId, turn_id: null, request_id: null },
        status: "succeeded",
        // Ids, times and the reason only: no title, text or name.
        result: {
          by: INACTIVE_CLEANUP,
          reason:
            row.deferred_reason ??
            (typeof why === "object"
              ? "period_changed"
              : why === "unheard"
                ? "nobody_hears"
                : "emergency_stop"),
          deleted_at: iso(row.deleted_at),
          deferred_at: iso(row.restored_at),
          admission_state: session.admissionState,
        },
        requestId: null,
      });
      return "released" as const;
    });
  }

  /**
   * Closes a session whose days ran out, as the system, so that its purge
   * finds it closed. Judged again under the close's lock: one let go of
   * meanwhile is left, and one something keeps waits.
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
          work: close,
          async stillDue(tx) {
            const [due] = rowsOf<{ keep: CleanupKeep }>(
              await tx.execute(sql`
                SELECT ${cleanupKeep(close)} AS keep FROM ${sessions} s
                JOIN session_cleanups c ON c.session_id = s.id
                WHERE s.id = ${sessionId}::uuid AND ${DUE}`),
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

  const idsOf = async (query: SQL) =>
    rowsOf<{ id: string }>(await db.execute(query)).map((row) => row.id);

  /** Counts what `act` did; one session failing leaves the others their turn. */
  const eachInto =
    (
      counted: Partial<Record<Outcome, number>> & { failed: number },
      onFailure?: (error: unknown) => void,
    ) =>
    async (
      ids: readonly string[],
      act: (id: string) => Promise<Outcome | null>,
    ) => {
      for (const id of ids) {
        try {
          const outcome = await act(id);
          if (outcome !== null) counted[outcome] = (counted[outcome] ?? 0) + 1;
        } catch (error) {
          counted.failed += 1;
          onFailure?.(error);
        }
      }
    };

  /**
   * Lets go of every booking the period now would not make: all of them while
   * it is off, and those a shorter one booked that are not unused for so long.
   */
  const letGoNotDue = async (
    each: ReturnType<typeof eachInto>,
    periodDays: number,
  ) =>
    each(
      await idsOf(sql`
        SELECT c.session_id AS id FROM session_cleanups c
        WHERE c.state = 'deleted'
          AND (${periodDays}::int = 0 OR c.period_days < ${periodDays}::int)`),
      (id) => letGo(id, { periodDays }),
    );

  /** Acts on those whose days ran out, in no order so that none is held back. */
  async function closeThoseDue(each: ReturnType<typeof eachInto>, atMost: SQL) {
    // From a day before, so that one nobody hears of any more is let go of
    // while it can be.
    await each(
      await idsOf(sql`
        SELECT c.session_id AS id FROM session_cleanups c
        WHERE c.state = 'deleted' AND c.slack_notice <> 'pending'
          AND c.purge_after <= now() + interval '1 day'
          AND NOT ${sessionHiddenByAdmin(sql`c.session_id`)}
        ORDER BY random() ${atMost}`),
      (id) => letGo(id, "unheard"),
    );
    // Before their close: one put back is closed by nothing, open or closed.
    await each(
      await idsOf(sql`
        SELECT c.session_id AS id FROM session_cleanups c
        JOIN ${sessions} s ON s.id = c.session_id
        WHERE ${DUE} AND ${deferReason} IS NOT NULL
        ORDER BY random() ${atMost}`),
      (id) => letGo(id, "open_decision"),
    );
    await each(
      await idsOf(sql`
        SELECT c.session_id AS id FROM session_cleanups c
        JOIN ${sessions} s ON s.id = c.session_id
        WHERE ${DUE} AND s.admission_state NOT IN ('closing', 'closed')
        ORDER BY random() ${atMost}`),
      closeDeleted,
    );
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
              WHERE c.state = 'deleted') AS some`),
        );
        if (!left?.some) return null;
      }
      // One replica takes the hour; the row is not held while it works.
      const taken = await db.transaction(async (tx) => {
        await startCleanupOver(tx, cleanupLapsed);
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
        booked: 0,
        released: 0,
        closed: 0,
        held: 0,
        waiting: 0,
        failed: 0,
      };
      const each = eachInto(applied, onFailure);

      await letGoNotDue(each, periodDays);
      // One whose line an emergency stop kept from its thread is let go, and
      // booked anew once the stop is over.
      await each(
        await idsOf(sql`
          SELECT c.session_id AS id FROM session_cleanups c
          WHERE c.state = 'deleted' AND c.slack_notice = 'pending'
            AND ${notices.outcome(sql`c.notice_id`)} = 'stopped'`),
        (id) => letGo(id, "stopped"),
      );
      // The days run from when its line was seen sent or seen not to go,
      // never from when it was queued; set once.
      for (const outcome of ["sent", "failed"]) {
        await countFromNow(
          db,
          sql`c.slack_notice = 'pending'
            AND ${notices.outcome(sql`c.notice_id`)} = ${outcome}`,
          sql`${outcome}::text`,
        );
      }

      if (on) {
        // Oldest first from where the last run stopped: the cheap bound first,
        // the clock on those alone.
        const due = sql`now() - make_interval(days => ${periodDays}::int)`;
        const candidates = await idsOf(sql`
          SELECT s.id FROM ${sessions} s
          LEFT JOIN session_cleanups c ON c.session_id = s.id
          CROSS JOIN session_cleanup_sweep w
          WHERE (c.session_id IS NULL OR c.state IN ('restored', 'notified'))
            AND s.created_at <= ${due}
            AND coalesce(s.last_turn_at, s.created_at) <= ${due}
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
          if (applied.booked >= SESSION_CLEANUPS_PER_RUN) break;
          last = id;
          const verdict = verdicts.get(id);
          if (verdict === "wait") applied.waiting += 1;
          if (verdict === "book") {
            await each([id], (one) => book(one, periodDays));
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
      }

      await closeThoseDue(each, sql`LIMIT ${SESSION_CLEANUPS_PER_RUN}`);
      return applied;
    },

    async unused({ workspaceId, periodDays, atMost }) {
      const last = sql`now() - make_interval(days => ${periodDays}::int)`;
      const read = await judge(
        db,
        close,
        periodDays,
        sql`s.workspace_id = ${workspaceId}::uuid
          AND (c.session_id IS NULL OR c.state IN ('restored', 'notified'))
          AND s.created_at <= ${last}
          AND coalesce(s.last_turn_at, s.created_at) <= ${last}`,
      );
      let due = 0;
      let more = false;
      for (const facts of read) {
        if (cleanupVerdict(facts) !== "book") continue;
        const [session] = await db
          .select()
          .from(sessions)
          .where(eq(sessions.id, facts.id));
        if (session === undefined || !(await restorable(db, session))) continue;
        if (!(await notices.heard(db, facts.id))) continue;
        if (due === atMost) {
          more = true;
          break;
        }
        due += 1;
      }
      const [booked] = rowsOf<{ n: number }>(
        await db.execute(sql`
          SELECT count(*)::int AS n FROM session_cleanups c
          WHERE c.workspace_id = ${workspaceId}::uuid AND c.state = 'deleted'`),
      );
      return { due, more, booked: Number(booked?.n ?? 0) };
    },

    async closeDue(periodDays, onFailure) {
      const run = { released: 0, closed: 0, held: 0, waiting: 0, failed: 0 };
      const each = eachInto(run, onFailure);
      await letGoNotDue(each, periodDays);
      // After a day without the cleanup their days start over first.
      const [lapsed] = rowsOf<{ lapsed: boolean }>(
        await db.execute(sql`SELECT ${cleanupLapsed} AS lapsed`),
      );
      if (lapsed?.lapsed) return run;
      await closeThoseDue(each, sql``);
      return run;
    },
  };
}
