import {
  TURN_EMERGENCY_STOPPED_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import type { StoredSourceSet, SurfaceProgressDue } from "@werft-ai/platform";
import {
  CHANNEL_READ_WITHHELD_REASON,
  readProgressState,
  SURFACE_PROGRESS_STOPPED_CODE,
  SURFACE_PROGRESS_SUPERSEDED_CODE,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { lockedDeletedSource } from "../conversations/index.ts";
import { providerThrottledNow } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { sessionLinks, slackOutbox } from "../schema.ts";
import { WAIT_KIND_OF_AW } from "../schema-shared.ts";
import {
  backgroundCutMark,
  backgroundMark,
  capacityWaitMark,
  closedReasonMark,
  type Expression,
  endedTurnMark,
  expression,
  firstAnswerableTurn,
  firstTurnStartedAt,
  joinSession,
  lastDenial,
  lastTurnSequence,
  lateStarts,
  personEndMark,
  personStop,
  pickedUpMark,
  sessionAlias,
  sessionCallTarget,
  sessionClosed,
  sessionHoldMark,
  sessionNeedsInput,
  storedProgressNote,
  unfinishedTurnMark,
  worksInBackground,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { linkMovable } from "./code-channel-links.ts";
import { START_LATE_MS } from "./late-starts.ts";
import {
  endsProgressMessage,
  endsWork,
  keepsProgressMessage,
} from "./link-posting.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { unreadFileCount } from "./session-files.ts";
import { nameableThread } from "./session-slack-place.ts";

// What each thread's one progress message should show, when that is not what
// its last update showed: the session's standing, and the agent's own note.

/**
 * How long an update Slack never confirmed waits before it is sent again,
 * doubled with each try; one that failed this often has been a day at it.
 */
const PROGRESS_AGAIN_SECONDS = 60;
const PROGRESS_AGAIN_TRIES = 11;

/** Codes that end an update for good: the same one again would end the same. */
const ENDS_UPDATE = [
  SURFACE_PROGRESS_STOPPED_CODE,
  SURFACE_PROGRESS_SUPERSEDED_CODE,
  CHANNEL_READ_WITHHELD_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  "not_addressed",
  "code_channel_audience",
  "missing_ts",
  "account_inactive",
  "channel_not_found",
  "invalid_auth",
  "is_archived",
  "missing_scope",
  "not_in_channel",
  "restricted_action",
  "token_revoked",
];

/**
 * Sends each message's newest update again when Slack may not show it: it was
 * refused for a reason that passes, or its edit was never confirmed. Editing
 * the same post to the same words twice is no harm; a first post Slack may
 * hold is left, as another would stand beside it.
 */
async function sendUnconfirmedAgain(db: Database): Promise<void> {
  await db.execute(sql`
    UPDATE slack_outbox u
    SET status = 'pending', error_code = NULL, next_attempt_at = NULL
    FROM session_links l, LATERAL (
      SELECT o.id FROM slack_outbox o
      WHERE o.installation_id = l.installation_id
        AND o.progress_key = 'progress:' || l.id
      ORDER BY o.seq DESC LIMIT 1) last
    WHERE u.id = last.id AND l.revoked_at IS NULL
      -- A closed link still owes the word that its work ended.
      AND (l.closed_at IS NULL OR l.closed_at > now() - interval '3 days')
      AND (u.status = 'failed' OR (u.status = 'uncertain' AND u.progress_ts IS NOT NULL))
      AND u.attempts BETWEEN 1 AND ${PROGRESS_AGAIN_TRIES}
      AND u.created_at < now()
        - make_interval(secs => ${PROGRESS_AGAIN_SECONDS} * power(2, u.attempts - 1))
      AND coalesce(u.error_code, '') NOT IN (${sqlLiterals(ENDS_UPDATE)})`);
}

const MENTIONED = sql.raw("'<@([UW][A-Z0-9]+)>'");

/**
 * What `link`'s work waits on a person for, `question` or `permission`, and
 * after a colon the Slack account of the one person who answers: for a
 * question whom the agent called last, in a reply since it asked, else in the
 * question, else whoever asked for the turn; for a permission whoever asked,
 * in their direct message alone, as elsewhere others may answer it too. A
 * query of one value.
 */
export const answererOf = (
  db: Database,
  link: Expression,
  session: Expression,
) =>
  sql`
  SELECT pr.kind || coalesce(':' || CASE WHEN pr.kind = 'question' THEN coalesce(
    (SELECT substring(rr.body->>'text' FROM ${MENTIONED}) FROM slack_outbox rr
     WHERE rr.session_link_id = ${link} AND rr.kind = 'reply'
       AND rr.created_at > pr.created_at
       AND rr.status IN ('pending', 'sending', 'sent')
       AND rr.body->>'text' ~ ${MENTIONED}
     ORDER BY rr.seq DESC LIMIT 1),
    substring(pr.payload::text FROM ${MENTIONED}),
    asker.external_user_id)
  WHEN session_links.channel_id LIKE 'D%' THEN asker.external_user_id END, '')
  FROM pending_requests pr JOIN turns qt ON qt.id = pr.turn_id
  LEFT JOIN LATERAL (SELECT la.external_user_id FROM linked_accounts la
     WHERE la.workspace_id = session_links.workspace_id
       AND la.user_id = coalesce(qt.actor_id, session_links.created_by)
       AND la.provider = 'slack' AND la.external_tenant = i.team_id
       AND la.status = 'active' LIMIT 1) asker ON true
  WHERE qt.session_id = ${session}
    AND qt.sequence = (${firstAnswerableTurn(db, session)})
    AND pr.resolved_at IS NULL
  ORDER BY pr.kind = 'question' DESC, pr.created_at DESC LIMIT 1`;

// The pull request or thread the agent has a wait open on, by its kind. One no
// person asked for leaves the work done as it is.
export const outsideWaitMark = (link: Expression, session: Expression) => sql`(
  SELECT 'waiting:' || (${lastTurnSequence(session, "ct")}) || ':' || ${WAIT_KIND_OF_AW}
    || coalesce(':' || (
      SELECT substring(wr.body->>'text' FROM ${MENTIONED}) FROM slack_outbox wr
      WHERE wr.session_link_id = ${link} AND wr.kind = 'reply'
        AND aw.target_kind = 'pr_review'
      ORDER BY wr.seq DESC LIMIT 1), '')
  FROM agent_waits aw
  WHERE aw.session_id = ${session} AND aw.state <> 'ended'
    AND NOT (aw.follows_reviews AND aw.note IS NULL)
  ORDER BY aw.created_at DESC LIMIT 1)`;

/**
 * Whether the thread was told that the work turn `turn` left was stopped for
 * its worker's seat: seatStopDedupeKey's row, spelled in SQL.
 */
const seatStopTold = (turn: SQL) => sql`EXISTS (
  SELECT 1 FROM slack_outbox sst
  WHERE sst.dedupe_key = 'seat-stop:' || session_links.workspace_id || ':'
      || session_links.session_id || ':' || ${turn}.attempt_id || ':'
      || session_links.id
    AND sst.created_at >= ${turn}.ended_at)`;

const workLocale = sessionNoticeLocale(
  expression(sql`"session_links"."session_id"`),
  sql`${sessionLinks.createdBy}`,
);

/** A query of the name of the member a Slack account is linked to. */
export const personAt = (at: {
  workspaceId: string;
  teamId: string;
  slackUserId: string;
}) => sql`SELECT u.display_name AS name FROM linked_accounts la
  JOIN users u ON u.id = la.user_id
  WHERE la.workspace_id = ${at.workspaceId}::uuid
    AND la.provider = 'slack' AND la.external_tenant = ${at.teamId}
    AND la.external_user_id = ${at.slackUserId} AND la.status = 'active'`;

type DueRow = {
  session_link_id: string;
  session_id: string;
  workspace_id: string;
  agent_id: string;
  slack_app_id: string;
  installation_id: string;
  team_id: string;
  channel_id: string;
  thread_ts: string;
  locale: UserLocale | null;
  state: string;
  updates: number | string;
  started_at: number | string | null;
  movable: boolean;
};

export async function progressDue(
  db: Database,
  limit: number,
  waitedMs: number,
): Promise<SurfaceProgressDue[]> {
  await sendUnconfirmedAgain(db);
  // The keys the adapter's slackProgressDedupeKey makes, spelled in SQL:
  // progress:<link>:<update>:<state>, under progress key progress:<link>.
  const session = expression(sql`session_links.session_id`);
  const link = expression(sql`session_links.id`);
  const row = sessionAlias("sessions");
  const rows = rowsOf<DueRow>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
      SELECT * FROM (
        SELECT
          session_links.id AS session_link_id,
          session_links.session_id,
          session_links.workspace_id,
          session_links.agent_id,
          a.id AS slack_app_id,
          session_links.installation_id,
          i.team_id,
          session_links.channel_id,
          session_links.thread_id AS thread_ts,
          ${workLocale} AS locale,
          ${firstTurnStartedAt(session)} AS started_at,
          ${linkMovable(sql.raw("session_links.id"))} AS movable,
          -- Closed or stopped: a word for the message that is up or on its way,
          -- never a first one. The link closes only after the closed row is in
          -- (closeFinishedLinks), and takes no update after.
          CASE WHEN last.dedupe_key IS NULL AND (${sessionClosed(row)}
            OR ${personEndMark(session)} IS NOT NULL) THEN NULL
          -- Nor of what an emergency stop held, once it is over: work that
          -- goes on then is told anew.
          WHEN (last.stopped OR ${row}.pause_reason = ${TURN_EMERGENCY_STOPPED_REASON})
            AND NOT ${sessionClosed(row)}
            AND coalesce(${sessionHoldMark(row, session)}, ${personEndMark(session)}) IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${slackOutbox} up
              WHERE up.installation_id = session_links.installation_id
                AND up.progress_key = 'progress:' || session_links.id
                AND up.status IN ('sent', 'sending')) THEN NULL
          ELSE coalesce(
            CASE WHEN ${sessionClosed(row)} THEN 'closed:' || (
              ${lastTurnSequence(session, "ct")}
            ) || ${closedReasonMark(row, session)} END,
            ${sessionHoldMark(row, session)},
            -- A stop of what runs behind the last turn is told once none does.
            CASE WHEN NOT ${worksInBackground(row)} THEN ${personEndMark(session)} END,
            -- A worker waiting for room, as the session's wait_reason reads it.
            ${capacityWaitMark(session, waitedMs)},
            -- Waiting on a person, as the session's public status reads it: a parked request leaves no turn in flight.
            -- Numbered by the lowest turn with a request still answerable, so a turn queued behind it changes nothing.
            CASE WHEN ${sessionNeedsInput(db)} THEN 'needs_input:' || (
              ${firstAnswerableTurn(db, session)}
            ) || coalesce(':' || (${answererOf(db, link, session)}), '') END,
            CASE WHEN ${providerThrottledNow(sessionCallTarget(row))} THEN 'provider_wait:' || substring(${unfinishedTurnMark(session)} FROM '^running:(.*)$') END, -- a running turn while the provider's 429 still says to wait
            ${pickedUpMark(row, session)},
            (SELECT 'start_late:' || ls.turn FROM (${lateStarts(START_LATE_MS)}) ls
             WHERE ls.session_id = ${session}),
            -- A stored needs_input from before reads like running.
            ${unfinishedTurnMark(session)},
            ${backgroundMark(row, session)},
            -- Nothing unfinished: only a message Slack holds is told so, so a first post still waiting is not overtaken by it.
            CASE WHEN EXISTS (
              SELECT 1 FROM ${slackOutbox} s
              WHERE s.installation_id = session_links.installation_id
                AND s.progress_key = 'progress:' || session_links.id
                AND s.status = 'sent'
            ) THEN coalesce(${outsideWaitMark(link, session)},
              ${backgroundCutMark(row, session, seatStopTold)},
              ${endedTurnMark(session)}, 'idle:0') END
          ) || coalesce('^' || NULLIF(${unreadFileCount(sql`session_links.session_id`)}, 0), '')
          || coalesce('~' || (
            SELECT pn.revision FROM session_progress_notes pn
            WHERE pn.session_id = ${session}), '') END AS state,
          last.dedupe_key AS last_key,
          last.again,
          coalesce(last.updates, 0) AS updates,
          ${keepsProgressMessage(sql.raw('"session_links"'))} AS keeps
        FROM session_links
        ${joinSession("sessions", "session_links.session_id")}
        JOIN slack_installations i ON i.id = session_links.installation_id
        JOIN slack_apps a ON a.app_id = i.app_id
        LEFT JOIN LATERAL (
          SELECT o.dedupe_key,
            -- A source was deleted before it went: said again without the note.
            o.status = 'voided_by_delete' AS again,
            o.error_code = ${TURN_EMERGENCY_STOPPED_REASON} AS stopped,
            (
            SELECT count(*) FROM ${slackOutbox} c
            WHERE c.installation_id = session_links.installation_id
              AND c.progress_key = 'progress:' || session_links.id
          ) AS updates
          FROM ${slackOutbox} o
          WHERE o.installation_id = session_links.installation_id
            AND o.progress_key = 'progress:' || session_links.id
          ORDER BY o.seq DESC
          LIMIT 1
        ) last ON true
        WHERE session_links.session_id IS NOT NULL
          AND session_links.revoked_at IS NULL
          AND NOT session_links.muted
          AND session_links.closed_at IS NULL
          AND i.status <> 'revoked'
          -- Never a top-level post: the message lives in the thread.
          AND (${keepsProgressMessage(sql.raw('"session_links"'))}
            OR ${endsProgressMessage(sql.raw('"session_links"'))})
      ) due
      -- What the newest update shows, whatever its number: two passes
      -- that numbered theirs alike both go in, and the newer state wins.
      WHERE due.state IS NOT NULL
        -- One its link stopped keeping takes only the work's end.
        AND (due.keeps OR ${endsWork(sql`('progress:l:0:' || due.state)`)})
        AND (coalesce(due.again, false)
          OR regexp_replace(due.last_key, '^progress:[^:]+:[0-9]+:', '') IS DISTINCT FROM due.state
            -- An earlier release told a denial's end as any cut turn's: that post stays as it is.
            AND NOT (due.state LIKE 'denied:%'
              AND due.last_key LIKE '%:idle:' || split_part(due.state, ':', 2) || ':cut%'))
        -- After the last word, even one a stale update came in behind.
        AND (coalesce(due.again, false) OR NOT EXISTS (
          SELECT 1 FROM ${slackOutbox} cl
          WHERE cl.installation_id = due.installation_id
            AND cl.progress_key = 'progress:' || due.session_link_id
            AND cl.dedupe_key LIKE 'progress:%:closed:%'))
      -- A stop changes every thread at once: those last shown at work go first.
      ORDER BY coalesce(split_part(due.last_key, ':', 4) = 'idle', false),
        due.session_link_id
      LIMIT ${limit}
    `),
    ),
  );
  const due: SurfaceProgressDue[] = [];
  for (const found of rows) {
    const told = await toldOf(db, found);
    due.push({
      sessionLinkId: found.session_link_id,
      sessionId: found.session_id,
      workspaceId: found.workspace_id,
      agentId: found.agent_id,
      slackAppId: found.slack_app_id,
      installationId: found.installation_id,
      channelId: found.channel_id,
      threadTs: found.thread_ts,
      locale: found.locale,
      state: found.state,
      updates: Number(found.updates),
      startedAt: found.started_at === null ? null : Number(found.started_at),
      movable: found.movable,
      ...told,
    });
  }
  return due;
}

type NoteRow = {
  plan: string | null;
  now: string | null;
  changed: string | null;
  learned: string | null;
  blocked_on: string | null;
  turn_sequence: number;
  sources: StoredSourceSet | null;
};

/** The agent's note, whom the state names, and when it came about. */
async function toldOf(
  db: Database,
  row: DueRow,
): Promise<
  Pick<
    SurfaceProgressDue,
    "note" | "sources" | "sourcesTurn" | "personName" | "since"
  >
> {
  const [stage, , , slackUserId] = readProgressState(row.state).mark.split(":");
  const ended =
    stage === "stopped" ? personStop : stage === "denied" ? lastDenial : null;
  const [stop] =
    ended !== null
      ? rowsOf<{ at: number | string; by: string | null }>(
          await db.execute(sql`
            SELECT extract(epoch FROM ps.at)::float8 AS at, ps.by
            FROM (${ended(expression(sql`${row.session_id}::uuid`))}) ps`),
        )
      : [];
  const person =
    stop?.by != null
      ? sql`SELECT u.display_name AS name FROM users u WHERE u.id = ${stop.by}::uuid`
      : slackUserId !== undefined
        ? personAt({
            workspaceId: row.workspace_id,
            teamId: row.team_id,
            slackUserId,
          })
        : null;
  const [named] =
    person !== null && (await nameableThread(db, row.session_link_id))
      ? rowsOf<{ name: string | null }>(await db.execute(person))
      : [];
  // A session stopped because its source was deleted says none of its words.
  const [note] =
    stage === "source_deleted"
      ? []
      : rowsOf<NoteRow>(
          await db.execute(sql`
            SELECT pn.plan, pn.now, pn.changed, pn.learned, pn.blocked_on,
              pn.turn_sequence, nt.sources
            FROM session_progress_notes pn
            JOIN turns nt ON nt.session_id = pn.session_id
              AND nt.sequence = pn.turn_sequence
            WHERE pn.session_id = ${row.session_id}::uuid`),
        );
  // Nor does a note made from a message since deleted, as its row would be
  // voided: the post keeps its Werft line alone.
  const kept =
    note !== undefined &&
    (note.sources === null ||
      (await db.transaction((tx) =>
        lockedDeletedSource(tx, {
          workspaceId: row.workspace_id,
          sessionId: row.session_id,
          sources: note.sources,
          throughTurn: note.turn_sequence,
        }),
      )) === null)
      ? note
      : null;
  return {
    note:
      kept &&
      storedProgressNote({
        plan: kept.plan,
        now: kept.now,
        changed: kept.changed,
        learned: kept.learned,
        blockedOn: kept.blocked_on,
      }),
    sources: kept?.sources ?? null,
    sourcesTurn: kept?.sources == null ? null : kept.turn_sequence,
    personName: named?.name ?? null,
    since: stop === undefined ? null : Number(stop.at),
  };
}
