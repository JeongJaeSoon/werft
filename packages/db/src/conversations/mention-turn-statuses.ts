import type { ConversationTurnId } from "@werft-ai/contracts";
import type {
  MentionThreadDue,
  MentionTurnDue,
  MentionTurnStatusStore,
  WebInputTurnDue,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyAwaitsMirror } from "./conversation-inputs.ts";
import { nothingDueOn } from "./conversation-turn-queue.ts";
import { turnWoken } from "./follow-up-wake.ts";

// A mention turn of the thread `s` whose "processing" is still due: as due()
// finds them, by the thread's own place, so it holds with no turn left.
const threadProcessing = (s: SQL) => sql`EXISTS (
  SELECT 1 FROM conversation_turns t
  JOIN conversation_topics tp ON tp.id = t.topic_id
  WHERE t.agent_id = ${s}.agent_id AND t.origin = 'm2'
    AND t.slack_installation_id IS NOT NULL
    AND t.slack_status_reset_at IS NULL
    AND tp.slack_team_id = ${s}.team_id
    AND tp.slack_channel_id = ${s}.channel_id
    AND tp.slack_thread_ts = ${s}.thread_ts
    AND EXISTS (SELECT 1 FROM conversation_engagements e
      WHERE e.conversation_turn_id = t.id AND e.kind = 'mention'))`;

const sameThread = (thread: MentionThreadDue) => sql`
  agent_id = ${thread.agentId}::uuid AND team_id = ${thread.thread.teamId}
  AND channel_id = ${thread.thread.channelId}
  AND thread_ts = ${thread.thread.threadTs}`;

// Left again: a send under way finds its rev gone by and leaves the thread
// to the next pass, which reads the turns afresh. Its claim holds, so no
// other pass sends beside it.
const LEFT_AGAIN = sql`ON CONFLICT (agent_id, team_id, channel_id, thread_ts)
  DO UPDATE SET rev = mention_thread_statuses.rev + 1`;

// A newer mention turn of turn `t`'s thread still due: its "processing" stays,
// and an `active` of `t` may have overtaken it. An unasked turn sets no
// "processing", so it holds none.
const NEWER_DUE = sql`EXISTS (SELECT 1 FROM conversation_turns n
  WHERE n.topic_id = t.topic_id AND n.id <> t.id
    AND n.origin = 'm2' AND n.slack_installation_id IS NOT NULL
    AND n.slack_status_reset_at IS NULL
    AND n.created_at > t.created_at
    AND NOT EXISTS (SELECT 1 FROM conversation_judgments j
      WHERE j.turn_id = n.id))`;

// Leaves the turn's thread to be set again, when `when` holds. Written in
// the statement that marks the turn, so no pass dies between the two. An
// unasked turn set no status, so it leaves none.
const leaveThreadOf = (turnId: ConversationTurnId, when: SQL) => sql`
  INSERT INTO mention_thread_statuses
    (workspace_id, agent_id, slack_installation_id, team_id, channel_id, thread_ts)
  SELECT t.workspace_id, t.agent_id, t.slack_installation_id,
    tp.slack_team_id, tp.slack_channel_id, tp.slack_thread_ts
  FROM conversation_turns t
  JOIN conversation_topics tp ON tp.id = t.topic_id
  WHERE t.id = ${turnId}::uuid AND t.slack_installation_id IS NOT NULL
    AND tp.slack_team_id IS NOT NULL AND tp.slack_channel_id IS NOT NULL
    AND tp.slack_thread_ts IS NOT NULL AND ${when}
    AND NOT EXISTS (SELECT 1 FROM conversation_judgments j
      WHERE j.turn_id = t.id)
  ${LEFT_AGAIN}`;

// A mention turn of the thread `s` that a pass may be setting back: its
// `active` can reach Slack after whatever this thread's send says. An
// unasked turn's claim sets nothing.
const threadResetHeld = (s: SQL, claimMs?: number) => sql`EXISTS (
  SELECT 1 FROM conversation_turns t
  JOIN conversation_topics tp ON tp.id = t.topic_id
  WHERE t.agent_id = ${s}.agent_id AND t.origin = 'm2'
    AND t.slack_installation_id IS NOT NULL
    AND t.slack_status_reset_at IS NULL
    AND t.slack_status_claimed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM conversation_judgments j
      WHERE j.turn_id = t.id)
    ${
      claimMs === undefined
        ? sql``
        : sql`AND t.slack_status_claimed_at >= now() - ${claimMs} * interval '1 millisecond'`
    }
    AND tp.slack_team_id = ${s}.team_id
    AND tp.slack_channel_id = ${s}.channel_id
    AND tp.slack_thread_ts = ${s}.thread_ts)`;

/**
 * Leaves each thread of the conversation's mention turns still due to be
 * set again, before a delete of its records takes them away: with no turn
 * left, it is set back to `active`.
 */
export function leaveMentionThreadResets(conversationId: string): SQL {
  return sql`
    INSERT INTO mention_thread_statuses
      (workspace_id, agent_id, slack_installation_id, team_id, channel_id, thread_ts)
    SELECT DISTINCT ON (t.agent_id, tp.slack_team_id, tp.slack_channel_id, tp.slack_thread_ts)
      t.workspace_id, t.agent_id, t.slack_installation_id,
      tp.slack_team_id, tp.slack_channel_id, tp.slack_thread_ts
    FROM conversation_turns t
    JOIN conversation_topics tp ON tp.id = t.topic_id
    WHERE t.conversation_id = ${conversationId}::uuid AND t.origin = 'm2'
      AND t.slack_installation_id IS NOT NULL
      AND t.slack_status_reset_at IS NULL
      AND tp.slack_team_id IS NOT NULL AND tp.slack_channel_id IS NOT NULL
      AND tp.slack_thread_ts IS NOT NULL
      AND EXISTS (SELECT 1 FROM conversation_engagements e
        WHERE e.conversation_turn_id = t.id AND e.kind = 'mention')
    ORDER BY t.agent_id, tp.slack_team_id, tp.slack_channel_id,
      tp.slack_thread_ts, t.created_at DESC
    ${LEFT_AGAIN}`;
}

/**
 * The mention turns whose Slack thread was set to "processing": which are
 * still due to be set back, and the claim and mark that tell a thread
 * `active` once, again only when a pass dies holding the claim.
 */
export function createPostgresMentionTurnStatuses(
  db: Database,
): MentionTurnStatusStore {
  const releaseThread = async (thread: MentionThreadDue) => {
    await db.execute(sql`
      UPDATE mention_thread_statuses SET claimed_at = NULL
      WHERE ${sameThread(thread)}`);
  };
  return {
    async due(limit, claimMs, at) {
      // One waiting for its place, or running, is not looked at until
      // something of it is due: however many wait, they never fill the pass
      // ahead of the turns that ended. By the pass's clock, which the
      // queue's times are of.
      const nothingDue = sql`NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
        WHERE q.turn_id = t.id
          AND ${nothingDueOn(sql`q`, sql`${at.toISOString()}::timestamptz`)})`;
      const rows = rowsOf<{
        id: ConversationTurnId;
        workspace_id: string;
        agent_id: string;
        created_at: Date | string;
        team_id: string | null;
        channel_id: string | null;
        thread_ts: string | null;
        slack_app_id: string | null;
        unsolicited: boolean;
        web: boolean;
        requeued_at: Date | string | null;
        running: boolean;
        ended_before: boolean;
      }>(
        // Each branch is its own partial index's walk: a Slack turn's, a web
        // input's, which has no installation, thread or claim, and a web
        // input's that was marked ended before what it decided was done.
        await db.execute(sql`
          SELECT * FROM ((
          SELECT t.id, t.workspace_id, t.agent_id, t.created_at,
            tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
            tp.slack_thread_ts AS thread_ts,
            (EXISTS (SELECT 1 FROM conversation_judgments j
              WHERE j.turn_id = t.id)
              OR ${turnWoken(sql`t.id`)}) AS unsolicited,
            (SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = t.slack_installation_id
                AND sa.agent_id = t.agent_id) AS slack_app_id,
            false AS web, NULL::timestamptz AS requeued_at, false AS running,
            false AS waits, false AS ended_before
          FROM conversation_turns t
          JOIN conversation_topics tp ON tp.id = t.topic_id
          WHERE t.slack_status_reset_at IS NULL
            AND t.slack_installation_id IS NOT NULL
            AND t.origin = 'm2'
            AND (t.slack_status_claimed_at IS NULL
              OR t.slack_status_claimed_at
                < now() - ${claimMs} * interval '1 millisecond')
            AND (tp.slack_thread_ts IS NOT NULL OR tp.floor)
            AND (EXISTS (SELECT 1 FROM conversation_engagements e
                WHERE e.conversation_turn_id = t.id AND e.kind = 'mention')
              OR EXISTS (SELECT 1 FROM conversation_judgments j
                WHERE j.turn_id = t.id)
              -- The agent's own woken turn: of no judgment, and ended as one
              -- of a judgment is.
              OR ${turnWoken(sql`t.id`)})
            AND ${nothingDue}
          ORDER BY t.created_at
          LIMIT ${limit}
          ) UNION ALL (
          SELECT t.id, t.workspace_id, t.agent_id, t.created_at,
            NULL, NULL, NULL, false, NULL, true, t.requeued_at,
            t.state = 'running', ${replyAwaitsMirror(sql`t`)} AS waits, false
          FROM conversation_turns t
          WHERE t.slack_status_reset_at IS NULL
            AND t.slack_installation_id IS NULL
            AND t.origin = 'm2'
            AND t.requester_kind = 'user'
            AND ${nothingDue}
          ORDER BY waits, t.created_at
          LIMIT ${limit}
          ) UNION ALL (
          SELECT t.id, t.workspace_id, t.agent_id, t.created_at,
            NULL, NULL, NULL, false, NULL, true, t.requeued_at, false,
            ${replyAwaitsMirror(sql`t`)} AS waits, true
          FROM conversation_turns t
          WHERE t.web_effects_due
            AND t.slack_status_reset_at IS NOT NULL
            AND t.slack_installation_id IS NULL
            AND t.origin = 'm2'
            AND t.requester_kind = 'user'
          ORDER BY waits, t.created_at
          LIMIT ${limit}
          )) due
          -- A web turn whose answer waits for its topic's mirror is looked
          -- at again each pass: last, so however many wait, they never
          -- fill the pass ahead of the turns that can end. One ended before
          -- goes after those that just did.
          ORDER BY waits, ended_before, created_at
          LIMIT ${limit}`),
      );
      return rows.map((row): MentionTurnDue | WebInputTurnDue => {
        const turn = {
          turnId: row.id,
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          createdAt: new Date(row.created_at),
        };
        if (row.web) {
          return {
            ...turn,
            web: true,
            requeuedAt:
              row.requeued_at === null ? null : new Date(row.requeued_at),
            running: row.running,
            ...(row.ended_before && { endedBefore: true as const }),
          };
        }
        // The Slack branch reads its topic's place, as it always has.
        return {
          ...turn,
          thread:
            row.thread_ts === null
              ? null
              : {
                  teamId: row.team_id as string,
                  channelId: row.channel_id as string,
                  threadTs: row.thread_ts,
                },
          appId: row.slack_app_id,
          ...(row.unsolicited ? { unsolicited: true as const } : {}),
        };
      });
    },

    async claimReset(turnId, claimMs) {
      // A newer turn of the thread still due holds its "processing": this
      // one is marked set back without being sent. A claim it held before,
      // of a pass that died, may have sent its `active` over that
      // "processing": the thread is left to be set again.
      const [claimed] = rowsOf<{ superseded: boolean }>(
        await db.execute(sql`
          WITH prior AS (
            SELECT id, slack_status_claimed_at IS NOT NULL AS held
            FROM conversation_turns WHERE id = ${turnId}::uuid),
          claimed AS (
            UPDATE conversation_turns t SET slack_status_claimed_at = now(),
              slack_status_reset_at = CASE WHEN ${NEWER_DUE} THEN now() END
            FROM prior p
            WHERE t.id = p.id AND t.slack_status_reset_at IS NULL
              AND (t.slack_status_claimed_at IS NULL
                OR t.slack_status_claimed_at
                  < now() - ${claimMs} * interval '1 millisecond')
            RETURNING t.slack_status_reset_at IS NOT NULL AS superseded, p.held),
          left_again AS (${leaveThreadOf(
            turnId,
            sql`EXISTS (SELECT 1 FROM claimed c WHERE c.superseded AND c.held)`,
          )})
          SELECT superseded FROM claimed`),
      );
      if (claimed === undefined) return "done";
      return claimed.superseded ? "superseded" : "send";
    },

    async confirmReset(turnId) {
      const left = rowsOf<{ rev: number }>(
        await db.execute(sql`
          WITH confirmed AS (
            UPDATE conversation_turns SET web_effects_due = false,
              slack_status_reset_at = coalesce(slack_status_reset_at, now())
            WHERE id = ${turnId}::uuid
              AND (slack_status_reset_at IS NULL OR web_effects_due)
              -- Its draft was started since the pass read it: still to open.
              AND NOT (task_effect IS NULL AND EXISTS (
                SELECT 1 FROM web_task_drafts d WHERE d.turn_id = ${turnId}::uuid
                  AND d.accepted_body IS NOT NULL)))
          ${leaveThreadOf(turnId, NEWER_DUE)}
          RETURNING rev`),
      );
      return left.length > 0;
    },

    async claimThreads(limit, claimMs) {
      const rows = rowsOf<{
        workspace_id: string;
        agent_id: string;
        team_id: string;
        channel_id: string;
        thread_ts: string;
        rev: number;
        slack_app_id: string | null;
        processing: boolean;
      }>(
        await db.execute(sql`
          UPDATE mention_thread_statuses s SET claimed_at = now()
          FROM (SELECT agent_id, team_id, channel_id, thread_ts
            FROM mention_thread_statuses q
            WHERE (q.claimed_at IS NULL
              OR q.claimed_at < now() - ${claimMs} * interval '1 millisecond')
              AND NOT ${threadResetHeld(sql`q`, claimMs)}
            ORDER BY created_at
            LIMIT ${limit}
            FOR UPDATE SKIP LOCKED) d
          WHERE (s.agent_id, s.team_id, s.channel_id, s.thread_ts)
            = (d.agent_id, d.team_id, d.channel_id, d.thread_ts)
          RETURNING s.workspace_id, s.agent_id, s.team_id, s.channel_id,
            s.thread_ts, s.rev,
            (SELECT sa.id FROM slack_installations i
              JOIN slack_apps sa ON sa.app_id = i.app_id
              WHERE i.id = s.slack_installation_id
                AND sa.agent_id = s.agent_id) AS slack_app_id,
            ${threadProcessing(sql`s`)} AS processing`),
      );
      return rows.map(
        (row): MentionThreadDue => ({
          workspaceId: row.workspace_id,
          agentId: row.agent_id,
          thread: {
            teamId: row.team_id,
            channelId: row.channel_id,
            threadTs: row.thread_ts,
          },
          appId: row.slack_app_id,
          status: row.processing ? "processing" : "active",
          rev: Number(row.rev),
        }),
      );
    },

    async threadSent(thread, sent) {
      // What the turns say now: a turn that ended, or one written, since
      // the claim read them leaves the thread for the next pass; so does
      // one a pass is setting back, whose `active` may land after this.
      const done = rowsOf(
        await db.execute(sql`
          DELETE FROM mention_thread_statuses s
          WHERE ${sameThread(thread)} AND rev = ${thread.rev}
            AND NOT ${threadResetHeld(sql`s`)}
            ${
              sent === null
                ? sql``
                : sql`AND ${threadProcessing(sql`s`)} = ${sent === "processing"}`
            }
          RETURNING rev`),
      );
      if (done.length > 0) return true;
      await releaseThread(thread);
      return false;
    },

    releaseThread,

    async releaseReset(turnId) {
      // A send that failed may still have reached Slack: as confirmReset.
      await db.execute(sql`
        WITH released AS (
          UPDATE conversation_turns SET slack_status_claimed_at = NULL
          WHERE id = ${turnId}::uuid AND slack_status_reset_at IS NULL)
        ${leaveThreadOf(turnId, NEWER_DUE)}`);
    },
  };
}
