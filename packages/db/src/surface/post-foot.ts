import type { SurfacePostFoot } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { talkWordsAnswered } from "../conversations/index.ts";
import { askLapsed } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import {
  type Expression,
  expression,
  firstAnswerableTurn,
  sessionNeedsInput,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { mayBeInSlack } from "./attached-outbox-rows.ts";
import { answererOf, outsideWaitMark, personAt } from "./progress-due.ts";
import { unreadFileCount } from "./session-files.ts";
import { nameableThread, readByMembersOnly } from "./session-slack-place.ts";

// What the line under an agent's post says: whom the work waits for, under
// the newest post alone, and where the progress message and the question are.

/** How the mark of a post that says someone is waited for begins. */
const WAITS = "foot:wait:";

const QUESTION_CARD = sql.raw("'prompt:'");

// Whether a later post of the agent's stands under row `o` in its thread.
const passed = sql`EXISTS (
  SELECT 1 FROM slack_outbox n
  WHERE n.session_link_id = o.session_link_id AND n.seq > o.seq
    AND n.kind IN ('reply', 'input_notice') AND n.status IN ('sending', 'sent'))`;

const session = expression(sql`session_links.session_id`);
const link = expression(sql`session_links.id`);

// The question the work waits on, `<Slack ts of its card>`, asked in the channel
// of row `o`: work in a code channel is answered in its old thread too.
const questionTs = (db: Database, of: Expression) => sql`(
  SELECT c.slack_ts FROM pending_requests qr
  JOIN turns qt ON qt.id = qr.turn_id
  JOIN slack_outbox c
    ON c.dedupe_key = ${QUESTION_CARD} || session_links.id || ':' || qr.request_id
  WHERE qt.session_id = ${of} AND qt.sequence = (${firstAnswerableTurn(db, of)})
    AND qr.kind = 'question' AND qr.resolved_at IS NULL AND c.slack_ts IS NOT NULL
    AND c.channel_id = o.channel_id
  ORDER BY qr.created_at DESC LIMIT 1)`;

// Reply `o` is the first its turn gave: the one its person was asked beside.
const firstOfTurn = sql`(o.kind = 'reply' AND NOT EXISTS (
  SELECT 1 FROM slack_outbox n
  WHERE n.session_link_id = o.session_link_id AND n.kind = 'reply'
    AND n.sources_turn = o.sources_turn AND n.seq < o.seq))`;

const ENDED = sql.raw(
  "('completed', 'failed', 'interrupted', 'cancelled', 'outcome_unknown')",
);

// How the work question `a` allowed goes in its person's own session: null when
// it never got there. One that failed is given a minute to be taken up again,
// and a post Slack never confirmed may be there.
const ownWork = sql`(
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM slack_outbox tp
      WHERE tp.session_id = pt.session_id AND tp.kind = 'thread_post'
        AND tp.sources_turn = pt.sequence
        AND (tp.status = 'sent' OR ${mayBeInSlack(sql.raw("tp"))})) THEN 'done'
    WHEN pt.status NOT IN ${ENDED}
      OR (pt.status IN ('failed', 'outcome_unknown')
        AND pt.ended_at > clock_timestamp() - interval '1 minute')
      OR EXISTS (SELECT 1 FROM slack_outbox tp
        WHERE tp.session_id = pt.session_id AND tp.kind = 'thread_post'
          AND tp.sources_turn = pt.sequence
          AND tp.status IN ('pending', 'sending')) THEN 'waiting'
    ELSE 'stopped' END
  FROM turns askt
  JOIN thread_personal_sessions p ON p.channel_id = a.slack_channel_id
    AND p.thread_ts = a.slack_thread_ts
    AND p.requester_user_id = a.requester_user_id
  JOIN slack_installations pi ON pi.id = p.installation_id
    AND pi.team_id = a.slack_team_id
  JOIN turns given ON given.session_id = p.session_id
    AND given.slack_message->>'ts' = askt.slack_message->>'ts'
  JOIN turns pt ON pt.session_id = p.session_id
    AND (pt.sequence = given.sequence OR pt.prepended_turn = given.sequence)
  WHERE askt.session_id = a.session_id AND askt.sequence = a.turn_sequence
  ORDER BY pt.sequence DESC LIMIT 1)`;

// Whether the work of question `a` still waits for its person: to decide, or to
// read its answer. Asked again since, the later question tells of it.
const askState = sql`CASE
  WHEN a.state = 'needed' THEN 'waiting'
  WHEN a.state = 'dropped' OR a.chosen = 'decline' THEN 'stopped'
  WHEN a.state = 'open' THEN CASE
    WHEN EXISTS (SELECT 1 FROM mcp_account_asks b
      WHERE b.server_id = a.server_id AND b.agent_id = a.agent_id
        AND b.requester_user_id = a.requester_user_id
        AND b.slack_team_id = a.slack_team_id
        AND b.slack_channel_id = a.slack_channel_id
        AND b.slack_thread_ts = a.slack_thread_ts
        AND b.state <> 'dropped' AND b.opened_at > a.opened_at) THEN 'done'
    WHEN ${askLapsed} THEN 'stopped'
    ELSE 'waiting' END
  WHEN a.carried_out_at IS NULL THEN 'waiting'
  ELSE coalesce(${ownWork}, 'stopped') END`;

/**
 * The mark of the line about reply `o`'s person and their own accounts, ending
 * in `:alone` when it stands in place of the reply's words; null for a turn
 * that needed none, and once the work was answered under words that stay.
 */
const askMark = sql`(
  SELECT CASE
    WHEN bool_or(w.state = 'waiting') THEN ${`${WAITS}ask`}::text
    WHEN bool_or(w.state = 'done') THEN CASE WHEN bool_and(w.alone) THEN 'foot:ask:done' END
    WHEN bool_or(w.state = 'stopped') THEN 'foot:ask:stopped' END
    || CASE WHEN bool_and(w.alone) THEN ':alone' ELSE '' END
  FROM (SELECT ${askState} AS state, NOT a.answered_rest AS alone
    FROM mcp_account_asks a
    WHERE a.session_id = o.session_id AND a.turn_sequence = o.sources_turn
      -- One asked on the web is told of there.
      AND a.slack_channel_id IS NOT NULL
      AND ${firstOfTurn}) w)`;

/** The mark a reply `o` should show: its wait, or `foot:none`. */
const footMark = (
  db: Database,
) => sql`CASE WHEN ${askMark} IS NOT NULL THEN ${askMark}
  WHEN ${passed} THEN 'foot:none' ELSE coalesce(
  CASE WHEN ${sessionNeedsInput(db)} THEN (
    SELECT ${WAITS}::text || w.who || '@' || w.ts
    FROM (SELECT (${answererOf(db, link, session)}) AS who, ${questionTs(db, session)} AS ts) w
    WHERE w.who LIKE 'question%' AND w.ts IS NOT NULL) END,
  (SELECT ${WAITS}::text || 'review' || coalesce(substring(m.mark FROM ':pr_review(:.*)$'), '')
   FROM (SELECT ${outsideWaitMark(link, session)} AS mark) m
   WHERE m.mark LIKE '%:pr_review%'),
  'foot:none') END`;

// Reply `o` is the thread's first answer.
const firstInThread = sql`(o.kind = 'reply' AND NOT EXISTS (
  SELECT 1 FROM slack_outbox n
  WHERE n.session_link_id = o.session_link_id AND n.kind = 'reply'
    AND n.seq < o.seq))`;

/** Owes a redraw to the reply question `askId` was put beside. */
export async function askedFootDue(tx: Database, askId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE slack_outbox SET settle_state = 'due'
    WHERE id IN (
      SELECT o.id FROM mcp_account_asks a
      JOIN slack_outbox o ON o.session_id = a.session_id
        AND o.sources_turn = a.turn_sequence AND ${firstOfTurn}
      WHERE a.id = ${askId}::uuid)
      AND settle_state IS DISTINCT FROM 'abandoned'`);
}

const ofReply = sql`
  FROM slack_outbox o
  JOIN session_links ON session_links.id = o.session_link_id
  JOIN sessions ON sessions.id = session_links.session_id
  JOIN slack_installations i ON i.id = session_links.installation_id`;

/**
 * What the line under outbox row `id` says now; null for a row that has none.
 * A reply that names who is waited for keeps that as its mark, so a later pass
 * finds it again (`markFeetDue`). Marked before it is sent: a mark with no
 * line under it is only drawn once more.
 */
export async function postFootOf(
  db: Database,
  id: string,
): Promise<SurfacePostFoot | null> {
  const [row] = rowsOf<{
    session_link_id: string;
    workspace_id: string;
    team_id: string;
    installation_id: string;
    channel_id: string;
    mark: string;
    asked_user_id: string | null;
    progress_ts: string | null;
    unread_files: number;
    opens_session: string | null;
    answers: string | null;
  }>(
    await db.execute(sql`
      SELECT o.session_link_id, o.workspace_id, i.team_id, o.installation_id,
        o.channel_id,
        CASE WHEN o.kind = 'reply' THEN ${footMark(db)} ELSE 'foot:none' END AS mark,
        (SELECT a.requester_slack_user_id FROM mcp_account_asks a
         WHERE a.session_id = o.session_id
           AND a.turn_sequence = o.sources_turn LIMIT 1) AS asked_user_id,
        (SELECT p.slack_ts FROM slack_outbox p
         WHERE p.installation_id = o.installation_id
           AND p.progress_key = 'progress:' || o.session_link_id
           AND p.status = 'sent' AND p.channel_id = o.channel_id
         ORDER BY p.seq DESC LIMIT 1) AS progress_ts,
        ${unreadFileCount(sql`session_links.session_id`)} AS unread_files,
        CASE WHEN ${firstInThread} THEN session_links.session_id END AS opens_session,
        CASE WHEN ${firstOfTurn} THEN ${talkWordsAnswered({
          session: sql`o.session_id`,
          turn: sql`o.sources_turn`,
          workspaceId: sql`o.workspace_id`,
        })} END AS answers
      ${ofReply}
      WHERE o.id = ${id}::uuid
        AND (o.kind = 'reply'
          OR (o.kind = 'input_notice' AND o.dedupe_key LIKE 'prompt:%'))`),
  );
  if (row === undefined) return null;
  const [, state, alone] =
    /^foot:(wait:ask|ask:stopped|ask:done)(:alone)?$/.exec(row.mark) ?? [];
  const [, who, slackUserId, askedTs] =
    /^foot:wait:(question|review)(?::([^@]*))?(?:@(.+))?$/.exec(row.mark) ?? [];
  // A post answered before it went out goes all the same, to be taken away.
  const waits = state === "ask:done" ? `${WAITS}ask:alone` : row.mark;
  if (waits.startsWith(WAITS)) {
    await db.execute(sql`
      UPDATE slack_outbox SET settle_rendered = ${waits}
      WHERE id = ${id}::uuid AND settle_rendered IS NULL`);
  }
  if (state !== undefined && row.asked_user_id !== null) {
    // In place of whomever else the work waits for.
    return {
      rendered: row.mark as SurfacePostFoot["rendered"],
      waits: null,
      asked: {
        slackUserId: row.asked_user_id,
        state:
          state === "wait:ask"
            ? "waiting"
            : state === "ask:done"
              ? "done"
              : "stopped",
        alone: alone !== undefined,
      },
      questionTs: null,
      progressTs: row.progress_ts,
      unreadFiles: row.unread_files,
      opensSession: row.opens_session,
      answers: row.answers,
    };
  }
  const nameable =
    slackUserId !== undefined &&
    (await nameableIn(db, {
      sessionLinkId: row.session_link_id,
      installationId: row.installation_id,
      channelId: row.channel_id,
    }));
  const [person] = nameable
    ? rowsOf<{ name: string | null }>(
        await db.execute(
          personAt({
            workspaceId: row.workspace_id,
            teamId: row.team_id,
            slackUserId,
          }),
        ),
      )
    : [];
  return {
    rendered: row.mark as SurfacePostFoot["rendered"],
    waits:
      who === undefined
        ? null
        : {
            for: who === "review" ? "review" : "question",
            personName: person?.name ?? null,
          },
    asked: null,
    questionTs: askedTs ?? null,
    progressTs: row.progress_ts,
    unreadFiles: row.unread_files,
    opensSession: row.opens_session,
    answers: row.answers,
  };
}

/**
 * Whether a person's name may be said in this post now: only members read its
 * thread, or it stands in one person's direct message.
 */
export const nameableIn = async (
  db: Database,
  post: {
    sessionLinkId: string | null;
    installationId: string;
    channelId: string;
  },
): Promise<boolean> =>
  post.sessionLinkId !== null &&
  (await nameableThread(db, post.sessionLinkId)) &&
  (post.channelId.startsWith("D") || (await readByMembersOnly(db, post)));

/** Owes a redraw to every reply whose line no longer names who is waited for. */
export async function markFeetDue(db: Database): Promise<number> {
  return rowsOf(
    await db.execute(sql`
      UPDATE slack_outbox SET settle_state = 'due'
      WHERE id IN (
        SELECT o.id ${ofReply}
        WHERE o.kind = 'reply' AND o.status = 'sent' AND o.slack_ts IS NOT NULL
          AND o.settle_rendered LIKE 'foot:wait:%'
          AND coalesce(o.settle_state, 'settled') = 'settled'
          AND o.settle_rendered IS DISTINCT FROM ${footMark(db)})
      RETURNING id`),
  ).length;
}

/**
 * Owes a redraw to the newest reply of link `linkId`, whose thread has a
 * question waiting again; one still to be sent is drawn again after it.
 */
export async function owesNewestFoot(
  tx: Database,
  linkId: string,
): Promise<void> {
  await tx.execute(sql`
    UPDATE slack_outbox SET settle_state = 'due'
    WHERE id = (
      SELECT o.id FROM slack_outbox o
      WHERE o.session_link_id = ${linkId}::uuid AND o.kind IN ('reply', 'input_notice')
      ORDER BY o.seq DESC LIMIT 1)
      AND kind = 'reply' AND settle_state IS DISTINCT FROM 'abandoned'`);
}
