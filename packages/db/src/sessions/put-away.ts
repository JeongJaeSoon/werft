import { randomUUID } from "node:crypto";
import type {
  HiddenSessionRelation,
  SESSION_CLEANUP_DEFERRED_REASON_VALUES,
  SessionRemovalCause,
} from "@werft-ai/contracts";
import { SESSION_CLEANUP_RESTORE_DAYS } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { readScope } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { hiddenSessions } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

// The one place a session is put out of sight and brought back. Every call
// names what does it, and that is kept: a hiding as its `hidden_sessions` row,
// the rest as the `cause` of its `session_cleanups` row. The caller holds the
// session, and writes the receipt.

/** Until when one unused is kept whole, counted from now. */
const UNUSED_KEPT_UNTIL = sql`now()
  + make_interval(days => ${SESSION_CLEANUP_RESTORE_DAYS}::int)`;

/** Whether the booked deletion `c` of an unused session can be called off. */
export const returnable = sql`(c.state = 'deleted'
  AND (c.purge_after > now() OR c.slack_notice = 'pending'))`;

/**
 * Whether the days of the booked deletion `c` are over for good: whatever
 * hides the session from here on, it is deleted and never comes back. Not
 * where a person hid it while they ran, which puts it in use (`putAway`).
 */
export const daysOver = sql`(c.state = 'deleted' AND NOT ${returnable}
  AND NOT EXISTS (SELECT 1 FROM hidden_sessions hs
    JOIN hidden_conversations hc ON hc.id = hs.hidden_id
    WHERE hs.session_id = c.session_id AND NOT hs.by_deletion
      AND hc.hidden_at < c.purge_after))`;

/**
 * The days of the booked deletions of unused sessions run from now for those
 * `which` holds of, over the row `c`: once the line that tells of one went or
 * can no longer go, and in a database brought back from a backup.
 */
export const countFromNow = (
  tx: Database,
  which: SQL,
  settled?: SQL,
): Promise<unknown> =>
  tx.execute(sql`
    UPDATE session_cleanups c SET purge_after = ${UNUSED_KEPT_UNTIL}
      ${settled ? sql`, slack_notice = ${settled}, notice_settled_at = now()` : sql``}
    WHERE c.state = 'deleted' AND ${which}`);

/** The sessions' unused days start over; `which` holds of the row `c`. */
const keepInUse = (
  tx: Database,
  sessionIds: readonly string[],
  which: SQL,
): Promise<unknown> =>
  tx.execute(sql`
    UPDATE session_cleanups c SET state = 'restored', restored_at = now(),
      restored_by_user_id = NULL
    WHERE c.session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])
      AND ${which}`);

/**
 * What put the session of `session_cleanups` row `c` away. A row of an earlier
 * release says no cause, and is told by what else that release kept of it.
 */
export const removalCause = sql<SessionRemovalCause>`coalesce(c.cause, CASE
  WHEN c.state NOT IN ('purging', 'purged') THEN 'unused'
  WHEN EXISTS (SELECT 1 FROM slack_uninstall_purges p
    WHERE c.session_id = ANY(p.session_ids)) THEN 'slack_removed'
  WHEN EXISTS (SELECT 1 FROM hidden_sessions hs
    WHERE hs.session_id = c.session_id) THEN 'person_deleted'
  WHEN c.deleted_at = c.notified_at THEN 'recorded'
  ELSE 'unused' END)`;

/** An owner hid a conversation: its sessions go with it, each once. */
type HiddenByPerson = {
  cause: "person_hid";
  hiddenId: string;
  sessions: readonly { sessionId: string; relation: HiddenSessionRelation }[];
  /** The booked deletion of what was hidden before takes them along. */
  byDeletion?: boolean | undefined;
};

/** Unused for the whole period: its deletion is booked, and it is hidden. */
type HiddenUnused = {
  cause: "unused";
  sessionId: string;
  noticeId: string;
  periodDays: number;
  /** What tells the last use of session `s` as `a.at`, as SQL to join. */
  clock: SQL;
};

/** Closed, and left to the purge, which takes it at once: there is no way back. */
type Removed = {
  cause: Exclude<SessionRemovalCause, "unused">;
  sessionId: string;
};

/** What the booking of an unused session says in its receipt. */
type UnusedRow = {
  last_used_at: Date | string;
  deleted_at: Date | string;
  purge_after: Date | string;
};

/** Answers the row of one booked as unused; null when it is already. */
export function putAway(
  tx: Database,
  act: HiddenUnused,
): Promise<UnusedRow | null>;
export function putAway(
  tx: Database,
  act: HiddenByPerson | Removed,
): Promise<null>;
export async function putAway(
  tx: Database,
  act: HiddenByPerson | HiddenUnused | Removed,
): Promise<UnusedRow | null> {
  switch (act.cause) {
    case "person_hid":
      if (act.sessions.length > 0) {
        await tx
          .insert(hiddenSessions)
          .values(
            act.sessions.map((session) => ({
              ...session,
              hiddenId: act.hiddenId,
              byDeletion: act.byDeletion ?? false,
            })),
          )
          .onConflictDoNothing();
        await keepInUse(
          tx,
          act.sessions.map((session) => session.sessionId),
          returnable,
        );
      }
      return null;
    case "unused": {
      const [row] = rowsOf<UnusedRow>(
        await tx.execute(sql`
          INSERT INTO session_cleanups AS c (session_id, workspace_id, state,
            cause, notice_id, period_days, last_used_at, notified_at,
            slack_notice, deleted_at, purge_after)
          SELECT s.id, s.workspace_id, 'deleted', 'unused',
            ${act.noticeId}::uuid, ${act.periodDays}::int, a.at, now(),
            'pending', now(), ${UNUSED_KEPT_UNTIL}
          FROM sessions s ${act.clock}
          WHERE s.id = ${act.sessionId}::uuid
          ON CONFLICT (session_id) DO UPDATE SET state = 'deleted',
            cause = 'unused', notice_id = EXCLUDED.notice_id,
            period_days = EXCLUDED.period_days,
            last_used_at = EXCLUDED.last_used_at,
            notified_at = EXCLUDED.notified_at, slack_notice = 'pending',
            notice_settled_at = NULL, delete_after = NULL,
            deleted_at = EXCLUDED.deleted_at,
            purge_after = EXCLUDED.purge_after, restored_by_user_id = NULL,
            deferred_at = NULL, deferred_reason = NULL
          WHERE c.state IN ('restored', 'notified')
          RETURNING last_used_at, deleted_at, purge_after`),
      );
      return row ?? null;
    }
    default:
      // The purge takes over a claim this old at once. A deletion made again
      // after a restore leaves what the row knew of its cause.
      await tx.execute(sql`
        INSERT INTO session_cleanups AS c (session_id, workspace_id, state,
          cause, notice_id, period_days, last_used_at, notified_at,
          slack_notice, deleted_at, purge_after, purge_claimed_at, share_scope)
        SELECT s.id, s.workspace_id, 'purging', ${act.cause}::text,
          ${randomUUID()}::uuid, 30, s.updated_at, now(), 'no_thread', now(),
          now(), 'epoch', ${readScope(sql`s`)}
        FROM sessions s WHERE s.id = ${act.sessionId}::uuid
        ON CONFLICT (session_id) DO UPDATE SET state = 'purging',
          cause = CASE WHEN EXCLUDED.cause = 'recorded'
            THEN coalesce(c.cause, EXCLUDED.cause) ELSE EXCLUDED.cause END,
          share_scope = EXCLUDED.share_scope,
          deleted_at = coalesce(c.deleted_at, now()),
          purge_after = now(), purge_claimed_at = 'epoch',
          deferred_at = NULL, deferred_reason = NULL
        WHERE c.state NOT IN ('purging', 'purged')`);
      return null;
  }
}

/**
 * Moves sessions from one hiding to another they are the conversation of; none
 * is seen meanwhile.
 */
export async function moveHidden(
  tx: Database,
  move: { from: string; to: string; sessionIds: readonly string[] },
): Promise<void> {
  await putAway(tx, {
    cause: "person_hid",
    hiddenId: move.to,
    sessions: move.sessionIds.map((sessionId) => ({
      sessionId,
      relation: "own" as const,
    })),
  });
  await tx
    .delete(hiddenSessions)
    .where(
      and(
        eq(hiddenSessions.hiddenId, move.from),
        inArray(hiddenSessions.sessionId, [...move.sessionIds]),
      ),
    );
}

/**
 * Brings back the sessions hidden with `hiddenId`, or those its deletion took
 * along alone, but for one hidden with another conversation as well. Each
 * counts as used now: what was hidden for long is not unused since. One whose
 * days as unused are over (`daysOver`) stays out of sight.
 */
async function showAgain(
  tx: Database,
  { hiddenId, byDeletion }: BackFromPerson,
): Promise<void> {
  const shown = rowsOf<{ id: string; over: boolean }>(
    await tx.execute(sql`
      WITH gone AS (DELETE FROM hidden_sessions
        WHERE hidden_id = ${hiddenId}::uuid
          ${byDeletion ? sql`AND by_deletion` : sql``}
        RETURNING session_id)
      SELECT session_id::text AS id, EXISTS (SELECT 1 FROM session_cleanups c
        WHERE c.session_id = gone.session_id AND ${daysOver}) AS over
      FROM gone
      WHERE NOT EXISTS (SELECT 1 FROM hidden_sessions hs
        WHERE hs.session_id = gone.session_id
          AND hs.hidden_id <> ${hiddenId}::uuid)`),
  ).flatMap((row) => (row.over ? [] : [row.id]));
  if (shown.length === 0) return;
  await tx.execute(sql`
    INSERT INTO session_cleanups (session_id, workspace_id, state, notice_id,
      period_days, last_used_at, notified_at, slack_notice, restored_at)
    SELECT s.id, s.workspace_id, 'restored', gen_random_uuid(), 30,
      s.updated_at, now(), 'no_thread', now()
    FROM sessions s WHERE s.id = ANY(${`{${shown.join(",")}}`}::uuid[])
    ON CONFLICT (session_id) DO NOTHING`);
  await keepInUse(tx, shown, sql`c.state NOT IN ('purging', 'purged')`);
}

type BackFromPerson = {
  cause: "person_hid";
  hiddenId: string;
  /** Those alone that its booked deletion took along. */
  byDeletion?: true;
};

/** One booked as unused, as it is once it is back. */
type BackRow = {
  restored_at: Date | string;
  deleted_at: Date | string;
  deferred_reason:
    | (typeof SESSION_CLEANUP_DEFERRED_REASON_VALUES)[number]
    | null;
};

/**
 * Undoes `putAway` of the same cause. Of one booked as unused it answers the
 * row, null when it is no longer to be brought back: while its days are not
 * over by `userId`, null for one Werft does not know or for itself, or once
 * they are by the cleanup, for the decision `deferred` names, as SQL over the
 * session `s`. One `unheard` of, or `notDue` by the period now, is brought back
 * at any time before its purge begins.
 */
export function bringBack(tx: Database, act: BackFromPerson): Promise<null>;
export function bringBack(
  tx: Database,
  act: { cause: "unused"; sessionId: string } & (
    | { userId: string | null }
    | { deferred: SQL }
    | { unheard: true }
    | { notDue: true }
  ),
): Promise<BackRow | null>;
export async function bringBack(
  tx: Database,
  act:
    | BackFromPerson
    | ({ cause: "unused"; sessionId: string } & (
        | { userId: string | null }
        | { deferred: SQL }
        | { unheard: true }
        | { notDue: true }
      )),
): Promise<BackRow | null> {
  if (act.cause === "person_hid") {
    await showAgain(tx, act);
    return null;
  }
  const by =
    "deferred" in act
      ? { user: sql`NULL::uuid`, open: act.deferred }
      : {
          user: sql`${"userId" in act ? act.userId : null}::uuid`,
          open: sql`NULL::text`,
        };
  const due =
    "userId" in act
      ? returnable
      : "deferred" in act
        ? sql`c.purge_after <= now() AND d.reason IS NOT NULL`
        : sql`true`;
  // One not due any more is let go of where a person hid it, and stays hidden.
  const inSight =
    "notDue" in act
      ? sql`true`
      : sql`NOT EXISTS (
          SELECT 1 FROM hidden_sessions hs WHERE hs.session_id = s.id)`;
  const [row] = rowsOf<BackRow>(
    await tx.execute(sql`
      UPDATE session_cleanups c SET state = 'restored', restored_at = now(),
        restored_by_user_id = ${by.user}, deferred_reason = d.reason,
        deferred_at = CASE WHEN d.reason IS NOT NULL THEN now() END
      FROM (SELECT s.id, ${by.open} AS reason FROM sessions s
        WHERE s.id = ${act.sessionId}::uuid AND ${inSight}) d
      WHERE c.session_id = d.id AND c.state = 'deleted' AND ${due}
      RETURNING c.restored_at, c.deleted_at, c.deferred_reason`),
  );
  return row ?? null;
}
