import type { AdmissionState } from "@werft-ai/contracts";
import {
  OPEN_PULL_REQUEST_STAGES,
  WAITING_PUSH_INTENT_STATUSES,
} from "@werft-ai/contracts";
import type {
  SurfaceThreadStatusClaim,
  SurfaceThreadStatusFacts,
  SurfaceThreadStatusFence,
  SurfaceThreadStatusReconcile,
  SurfaceThreadStatusStore,
} from "@werft-ai/platform";
import { IN_FLIGHT_STATUSES } from "@werft-ai/platform";
import { exists, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  actionableOfSession,
  sessionExecutionRevoked,
  sessionsJoined,
  sessionsRowId,
  sessionTurnIn,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import { channelLeft } from "./slack-channel-left.ts";
import { ms, type Raw } from "./slack-shared.ts";

const dateOf = (value: unknown) =>
  value === null || value === undefined ? null : new Date(value as string);

// A link whose thread Slack still takes a status of: its session attached, its
// installation live, and the bot still in its channel.
const REACHABLE_LINK = sql`
  l.session_id IS NOT NULL
  AND NOT ${channelLeft(sql`l.installation_id`, sql`l.channel_id`)}
  AND EXISTS (
    SELECT 1 FROM slack_installations i
    WHERE i.id = l.installation_id AND i.status <> 'revoked'
  )`;

// A link the status follows its session on: also not detached, nor muted.
const liveLink = () =>
  sql`${REACHABLE_LINK} AND NOT ${linkDetached()} AND NOT l.muted`;

// A detached link whose thread still shows its session at work, or may: owed
// one idle status, unless the thread has a new session, whose status it shows.
const leftAtWork = () => sql`${linkDetached()}
  AND (c.sent_status IN ('processing', 'suspended')
    OR c.uncertain_latest_at IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM session_links nl
    WHERE nl.installation_id = l.installation_id
      AND nl.surface_ref = l.surface_ref
      AND nl.closed_at IS NULL AND nl.id <> l.id)`;

const TARGET = sql`
  l.id AS session_link_id, l.session_id, l.workspace_id, a.id AS slack_app_id,
  l.channel_id, l.thread_id`;

const TARGET_JOIN = sql`
  JOIN slack_installations si ON si.id = l.installation_id
  JOIN slack_apps a ON a.app_id = si.app_id AND a.workspace_id = l.workspace_id`;

const targetOf = (row: Raw) => ({
  sessionLinkId: row.session_link_id as string,
  sessionId: row.session_id as string,
  workspaceId: row.workspace_id as string,
  slackAppId: row.slack_app_id as string,
  channelId: row.channel_id as string,
  threadTs: row.thread_id as string,
});

const fenced = (fence: SurfaceThreadStatusFence) =>
  sql`session_link_id = ${fence.sessionLinkId} AND claim_token = ${fence.claimToken}`;

const RELEASED = sql`claim_token = NULL, lease_expires_at = NULL, inflight_at = NULL`;

export function createPostgresSlackThreadStatusStore(
  db: Database,
): SurfaceThreadStatusStore {
  const factsOf = async (sessionIds: string[]) => {
    if (sessionIds.length === 0)
      return new Map<string, SurfaceThreadStatusFacts>();
    const sessions = sessionsJoined();
    const SESSION_ID = sessionsRowId();
    const turnIs = (statuses: readonly string[]) =>
      sessionTurnIn('"sessions"."id"', statuses);
    const rows = await db
      .select({
        id: sessions.id,
        admissionState: sessions.admissionState,
        executionRevoked: sessionExecutionRevoked(),
        unknownTurn: turnIs(["outcome_unknown"]),
        runningTurn: turnIs(IN_FLIGHT_STATUSES),
        queuedTurn: turnIs(["queued"]),
        answerableRequest: exists(actionableOfSession(db)),
        actionStages: sql<
          { kind: "push_intent" | "pull_request"; id: string; state: string }[]
        >`coalesce((
          SELECT json_agg(stage ORDER BY stage.created_at) FROM (
            SELECT 'push_intent' AS kind, i.id, i.status AS state, i.created_at
            FROM push_intents i
            WHERE i.session_id = ${SESSION_ID} AND i.status IN (${sqlLiterals(WAITING_PUSH_INTENT_STATUSES)})
            UNION ALL
            SELECT 'pull_request', p.id, p.pr_state, p.created_at
            FROM push_requests p
            WHERE p.session_id = ${SESSION_ID} AND p.pr_state IN (${sqlLiterals(OPEN_PULL_REQUEST_STAGES)})
          ) stage
        ), '[]'::json)`,
      })
      .from(sessions.table)
      .where(
        sql`${sessions.id} IN (${sql.join(
          sessionIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`,
      );
    return new Map(
      rows.map((row) => [
        row.id,
        {
          admissionState: row.admissionState as AdmissionState,
          executionRevoked: Boolean(row.executionRevoked),
          unknownTurn: Boolean(row.unknownTurn),
          answerableRequest: Boolean(row.answerableRequest),
          runningTurn: Boolean(row.runningTurn),
          queuedTurn: Boolean(row.queuedTurn),
          actionStages: row.actionStages.map(({ kind, id, state }) => ({
            kind,
            id,
            state,
          })),
        } satisfies SurfaceThreadStatusFacts,
      ]),
    );
  };

  // One statement whatever holds the lease: the bound is computed from the
  // columns before the update, and never moves next_at earlier than a
  // Retry-After or an earlier bound.
  const recordUncertain = (start: SQL, windowMs: number) => sql`
    uncertain_rev = uncertain_rev + 1,
    uncertain_latest_at = greatest(uncertain_latest_at, ${start}),
    next_at = greatest(next_at, greatest(uncertain_latest_at, ${start}) + ${ms(windowMs)})`;

  return {
    async expireInflight({ graceMs, windowMs }) {
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET
            ${recordUncertain(sql`inflight_at`, windowMs)},
            ${RELEASED}
          WHERE inflight_at IS NOT NULL
            AND lease_expires_at + ${ms(graceMs)} <= now()
          RETURNING session_link_id`),
      );
      return rows.length;
    },

    async claim({ limit, leaseMs, graceMs }) {
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status st SET
            claim_token = gen_random_uuid(),
            lease_expires_at = now() + ${ms(leaseMs)}
          FROM (
            SELECT c.session_link_id, c.claim_token IS NOT NULL AS inherited
            FROM slack_thread_status c
            JOIN session_links l ON l.id = c.session_link_id
            WHERE ((${liveLink()}
                AND (c.dirty_rev > c.sent_rev OR c.uncertain_latest_at IS NOT NULL))
              OR (${REACHABLE_LINK} AND ${leftAtWork()}))
              AND c.disabled_reason IS NULL
              AND c.inflight_at IS NULL
              AND (c.claim_token IS NULL OR c.lease_expires_at + ${ms(graceMs)} <= now())
              AND (c.next_at IS NULL OR c.next_at <= now())
            ORDER BY c.next_at NULLS FIRST, c.session_link_id
            LIMIT ${limit}
            FOR UPDATE OF c SKIP LOCKED
          ) pick, session_links l ${TARGET_JOIN}
          WHERE st.session_link_id = pick.session_link_id
            AND l.id = st.session_link_id
          RETURNING ${TARGET}, st.claim_token, st.dirty_rev, st.uncertain_rev,
            st.uncertain_latest_at IS NOT NULL AS uncertain, pick.inherited,
            st.sent_status, st.sent_at, ${linkDetached()} AS detached`),
      );
      return rows.map(
        (row): SurfaceThreadStatusClaim => ({
          ...targetOf(row),
          claimToken: row.claim_token as string,
          dirtyRev: Number(row.dirty_rev),
          uncertainRev: Number(row.uncertain_rev),
          uncertain: Boolean(row.uncertain),
          inherited: Boolean(row.inherited),
          sentStatus: (row.sent_status as string | null) ?? null,
          sentAt: dateOf(row.sent_at),
          detached: Boolean(row.detached),
        }),
      );
    },

    async facts(sessionId) {
      return (await factsOf([sessionId])).get(sessionId) ?? null;
    },

    async beginSend(fence, minLeaseLeftMs) {
      const [row] = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET inflight_at = now()
          WHERE ${fenced(fence)}
            AND NOT EXISTS (
              SELECT 1 FROM session_links ll
              WHERE ll.id = slack_thread_status.session_link_id
                AND ${channelLeft(sql`ll.installation_id`, sql`ll.channel_id`)}
            )
            AND lease_expires_at > now() + ${ms(minLeaseLeftMs)}
          RETURNING inflight_at`),
      );
      return row === undefined ? null : dateOf(row.inflight_at);
    },

    async finish(fence, sent) {
      // inflight_at is this send's own start, to the microsecond.
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET
            sent_rev = greatest(sent_rev, ${sent.dirtyRev}),
            sent_status = ${sent.status},
            sent_at = inflight_at,
            uncertain_latest_at = CASE
              WHEN uncertain_rev = ${sent.uncertainRev}
                AND inflight_at >= uncertain_latest_at + ${ms(sent.windowMs)}
              THEN NULL ELSE uncertain_latest_at END,
            next_at = CASE
              WHEN uncertain_rev = ${sent.uncertainRev}
                AND inflight_at >= uncertain_latest_at + ${ms(sent.windowMs)}
              THEN NULL ELSE next_at END,
            ${RELEASED}
          WHERE ${fenced(fence)} AND inflight_at IS NOT NULL
          RETURNING session_link_id`),
      );
      return rows.length > 0;
    },

    async skip(fence, dirtyRev) {
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET
            sent_rev = greatest(sent_rev, ${dirtyRev}),
            ${RELEASED}
          WHERE ${fenced(fence)}
          RETURNING session_link_id`),
      );
      return rows.length > 0;
    },

    async uncertain(fence, startedAt, windowMs) {
      // The row's own start while the lease is still this writer's; the
      // writer's reading of it otherwise.
      const start = sql`coalesce(
        CASE WHEN claim_token = ${fence.claimToken} THEN inflight_at END,
        ${startedAt.toISOString()}::timestamptz)`;
      await db.execute(sql`
        UPDATE slack_thread_status SET
          ${recordUncertain(start, windowMs)},
          inflight_at = CASE WHEN claim_token = ${fence.claimToken} THEN NULL ELSE inflight_at END,
          lease_expires_at = CASE WHEN claim_token = ${fence.claimToken} THEN NULL ELSE lease_expires_at END,
          claim_token = CASE WHEN claim_token = ${fence.claimToken} THEN NULL ELSE claim_token END
        WHERE session_link_id = ${fence.sessionLinkId}`);
    },

    async defer(fence, retryInMs) {
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET
            next_at = greatest(next_at, now() + ${ms(retryInMs)}),
            ${RELEASED}
          WHERE ${fenced(fence)}
          RETURNING session_link_id`),
      );
      return rows.length > 0;
    },

    async disable(fence, reason) {
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          UPDATE slack_thread_status SET
            disabled_reason = ${reason},
            disabled_at = now(),
            ${RELEASED}
          WHERE ${fenced(fence)}
          RETURNING session_link_id`),
      );
      return rows.length > 0;
    },

    async reconcileBatch({ limit, disabledForMs }) {
      await db.execute(sql`
        UPDATE slack_thread_status st SET
          disabled_reason = NULL,
          disabled_at = NULL,
          dirty_rev = st.dirty_rev + 1
        FROM session_links l
        JOIN slack_installations i ON i.id = l.installation_id
        WHERE l.id = st.session_link_id
          AND st.disabled_reason IS NOT NULL
          AND (st.disabled_at + ${ms(disabledForMs)} <= now()
            OR i.verified_at > st.disabled_at)`);
      const rows = await rowsOf<Raw>(
        await db.execute(sql`
          SELECT ${TARGET}, st.sent_status, st.sent_at
          FROM session_links l
          ${TARGET_JOIN}
          LEFT JOIN slack_thread_status st ON st.session_link_id = l.id
          WHERE ${liveLink()}
            AND (st.session_link_id IS NULL OR (
              st.sent_status IS DISTINCT FROM 'closed'
              AND st.disabled_reason IS NULL))
          ORDER BY st.reconciled_at NULLS FIRST, l.id
          LIMIT ${limit}`),
      );
      const facts = await factsOf(rows.map((row) => row.session_id as string));
      return rows.flatMap((row): SurfaceThreadStatusReconcile[] => {
        const found = facts.get(row.session_id as string);
        return found === undefined
          ? []
          : [
              {
                ...targetOf(row),
                sentStatus: (row.sent_status as string | null) ?? null,
                sentAt: dateOf(row.sent_at),
                facts: found,
              },
            ];
      });
    },

    async reconciled(marks) {
      if (marks.length === 0) return;
      const values = sql.join(
        marks.map(
          (mark) => sql`(${mark.sessionLinkId}::uuid, ${mark.dirty}::boolean)`,
        ),
        sql`, `,
      );
      // A new row is due either way (dirty_rev over sent_rev 0); on an
      // existing one the inserted rev less one is the step.
      await db.execute(sql`
        INSERT INTO slack_thread_status AS st (session_link_id, reconciled_at, dirty_rev)
        SELECT v.id, now(), CASE WHEN v.dirty THEN 2 ELSE 1 END
        FROM (VALUES ${values}) AS v(id, dirty)
        ORDER BY v.id
        ON CONFLICT (session_link_id) DO UPDATE SET
          reconciled_at = now(),
          dirty_rev = st.dirty_rev + EXCLUDED.dirty_rev - 1`);
    },
  };
}

/** Raises the dirty rev of a session's live links (a post in its thread). */
export async function touchSlackThreadStatus(
  db: Database,
  sessionId: string,
): Promise<void> {
  await db.execute(sql`SELECT slack_thread_status_touch(${sessionId}::uuid)`);
}
