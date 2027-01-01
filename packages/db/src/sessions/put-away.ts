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

/** The cleanup's notice ran out: hidden, and restorable for some days. */
type HiddenUnused = { cause: "unused"; sessionId: string };

/** Closed, and left to the purge, which takes it at once: there is no way back. */
type Removed = {
  cause: Exclude<SessionRemovalCause, "unused">;
  sessionId: string;
};

/** What the cleanup's hiding says in its receipt. */
type UnusedRow = {
  last_used_at: Date | string;
  notified_at: Date | string;
  slack_notice: string;
  deleted_at: Date | string;
  purge_after: Date | string;
};

/** Answers the row of one hidden as unused; null when its notice was let go. */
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
      }
      return null;
    case "unused": {
      const [row] = rowsOf<UnusedRow>(
        await tx.execute(sql`
          UPDATE session_cleanups SET state = 'deleted', cause = 'unused',
            deleted_at = now(), purge_after = now()
              + make_interval(days => ${SESSION_CLEANUP_RESTORE_DAYS}::int)
          WHERE session_id = ${act.sessionId}::uuid AND state = 'notified'
          RETURNING last_used_at, notified_at, slack_notice, deleted_at,
            purge_after`),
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
 * along alone, but for one hidden with another conversation as well. The
 * cleanup of unused sessions, which left them alone, starts its days over: a
 * notice given before is given again, and one it had hidden can be restored
 * for as long as at first.
 */
async function showAgain(
  tx: Database,
  { hiddenId, byDeletion }: BackFromPerson,
): Promise<void> {
  const shown = rowsOf<{ id: string }>(
    await tx.execute(sql`
      WITH gone AS (DELETE FROM hidden_sessions
        WHERE hidden_id = ${hiddenId}::uuid
          ${byDeletion ? sql`AND by_deletion` : sql``}
        RETURNING session_id)
      SELECT session_id::text AS id FROM gone
      WHERE NOT EXISTS (SELECT 1 FROM hidden_sessions hs
        WHERE hs.session_id = gone.session_id
          AND hs.hidden_id <> ${hiddenId}::uuid)`),
  ).map((row) => row.id);
  if (shown.length === 0) return;
  const ids = sql`(${sql.join(
    shown.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
  await tx.execute(sql`
    DELETE FROM session_cleanups
    WHERE session_id IN ${ids} AND state = 'notified'`);
  await tx.execute(sql`
    UPDATE session_cleanups SET purge_after = greatest(purge_after,
      now() + make_interval(days => ${SESSION_CLEANUP_RESTORE_DAYS}::int))
    WHERE session_id IN ${ids} AND state = 'deleted'`);
}

type BackFromPerson = {
  cause: "person_hid";
  hiddenId: string;
  /** Those alone that its booked deletion took along. */
  byDeletion?: true;
};

/** One the cleanup hid, as it is once it is back. */
type BackRow = {
  restored_at: Date | string;
  deleted_at: Date | string;
  notice_id: string;
  deferred_reason:
    | (typeof SESSION_CLEANUP_DEFERRED_REASON_VALUES)[number]
    | null;
};

/**
 * Undoes `putAway` of the same cause. Of one hidden as unused it answers the
 * row, null when it is no longer to be brought back: by `userId` within its
 * restore days, or once those ran out by the cleanup itself, for the decision
 * `deferred` names, as SQL over the session `s`.
 */
export function bringBack(tx: Database, act: BackFromPerson): Promise<null>;
export function bringBack(
  tx: Database,
  act: { cause: "unused"; sessionId: string } & (
    | { userId: string }
    | { deferred: SQL }
  ),
): Promise<BackRow | null>;
export async function bringBack(
  tx: Database,
  act:
    | BackFromPerson
    | ({ cause: "unused"; sessionId: string } & (
        | { userId: string }
        | { deferred: SQL }
      )),
): Promise<BackRow | null> {
  if (act.cause === "person_hid") {
    await showAgain(tx, act);
    return null;
  }
  const by =
    "userId" in act
      ? { user: sql`${act.userId}::uuid`, open: sql`NULL::text` }
      : { user: sql`NULL::uuid`, open: act.deferred };
  const due =
    "userId" in act
      ? sql`c.purge_after > now()`
      : sql`c.purge_after <= now() AND d.reason IS NOT NULL`;
  const [row] = rowsOf<BackRow>(
    await tx.execute(sql`
      UPDATE session_cleanups c SET state = 'restored', restored_at = now(),
        restored_by_user_id = ${by.user}, deferred_reason = d.reason,
        deferred_at = CASE WHEN d.reason IS NOT NULL THEN now() END
      FROM (SELECT s.id, ${by.open} AS reason FROM sessions s
        WHERE s.id = ${act.sessionId}::uuid AND NOT EXISTS (
          SELECT 1 FROM hidden_sessions hs WHERE hs.session_id = s.id)) d
      WHERE c.session_id = d.id AND c.state = 'deleted' AND ${due}
      RETURNING c.restored_at, c.deleted_at, c.notice_id, c.deferred_reason`),
  );
  return row ?? null;
}
