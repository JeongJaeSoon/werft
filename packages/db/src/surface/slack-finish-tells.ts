import type { SlackStatusEmoji } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  expression,
  fromSessions,
  ownTurn,
  sessionAlias,
  workUnfinished,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { FOLLOWING, marksAsTheyStand } from "./slack-request-marks.ts";

/** A person to be told that the work of a message ended, or that it did not. */
export type SlackFinishTell = {
  workspaceId: string;
  agentId: string;
  agentName: string;
  slackAppId: string;
  installationId: string;
  teamId: string;
  channelId: string;
  /** The message that asked for the work. */
  ts: string;
  slackUserId: string;
  /** The session the work went on in; null for one a turn answered itself. */
  sessionId: string | null;
  /**
   * The work is done; else it ended with nothing to tell of, or went on where
   * its thread is told of it no more.
   */
  done: boolean;
  /** The answer it ended in, else the asking message. */
  result: { ts: string; threadTs: string | null };
};

/** Long enough for a message sent as the bell went on to have been read. */
const UNREAD_MINUTES = 10;
/** How long an answer still on its way to its thread is waited for. */
const ANSWER_MINUTES = 2;

const DONE = sql.raw(`'${"white_check_mark" satisfies SlackStatusEmoji}'`);

/** Whether anyone asked to be told of the end of the work of the mark `m`. */
const TOLD_OF = sql.raw(`EXISTS (SELECT 1 FROM slack_finish_tells t
  WHERE t.agent_id = m.agent_id AND t.team_id = m.team_id
    AND t.channel_id = m.channel_id AND t.ts = m.ts)`);

/**
 * Forgets whoever asked to be told of work that is done by now, where `which`
 * says of the message's mark `w`: an emergency stop met it before they were.
 * Work the stop cut off, or that waits, is told of once it is done after all.
 */
export async function forgetEndedFinishTells(
  tx: Database,
  which: SQL,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM slack_finish_tells f
    USING (${marksAsTheyStand(tx, TOLD_OF)}) w
    WHERE f.agent_id = w.agent_id AND f.team_id = w.team_id
      AND f.channel_id = w.channel_id AND f.ts = w.ts AND ${which}
      AND (w.session_id IS NULL OR w.state LIKE 'closed:%'
        OR CASE WHEN w.newer THEN w.asked_turn = 'completed'
          ELSE (SELECT t.status FROM turns t WHERE t.session_id = w.session_id
                AND ${ownTurn(sql.raw("t"))}
              ORDER BY t.sequence DESC LIMIT 1) = 'completed'
            AND NOT EXISTS (SELECT 1 FROM agent_waits aw
              WHERE aw.session_id = w.session_id AND aw.state <> 'ended')
            AND NOT EXISTS (SELECT 1 ${fromSessions("sessions")}
              WHERE sessions.id = w.session_id AND ${workUnfinished(
                sessionAlias("sessions"),
                expression(sql`sessions.id`),
              )})
          END)`);
}

/** Who asked, by the bell on a message, to be told once its work is done. */
export function createPostgresSlackFinishTells(db: Database) {
  return {
    /**
     * Keeps the wish, where the message asked this agent for work or is one not
     * read yet. On any other message nothing is kept.
     */
    async tellWhenDone(input: {
      workspaceId: string;
      teamId: string;
      channelId: string;
      agentId: string;
      ts: string;
      slackUserId: string;
    }): Promise<void> {
      await db.execute(sql`
        INSERT INTO slack_finish_tells (
          workspace_id, agent_id, team_id, channel_id, ts, slack_user_id)
        SELECT ${input.workspaceId}::uuid, ${input.agentId}::uuid,
          ${input.teamId}::text, ${input.channelId}::text, ${input.ts}::text,
          ${input.slackUserId}::text
        WHERE EXISTS (SELECT 1 FROM slack_request_marks m
            WHERE m.agent_id = ${input.agentId}::uuid
              AND m.team_id = ${input.teamId}
              AND m.channel_id = ${input.channelId} AND m.ts = ${input.ts})
          OR EXISTS (SELECT 1 FROM slack_inbound_events e
            WHERE e.status = 'received'
              AND e.agent_id = ${input.agentId}::uuid
              AND e.team_id = ${input.teamId}
              AND (e.payload->'event'->>'channel' = ${input.channelId}
                  AND e.payload->'event'->>'ts' = ${input.ts}
                OR e.payload->'event'->'item'->>'channel' = ${input.channelId}
                  AND e.payload->'event'->'item'->>'ts' = ${input.ts}))
        ON CONFLICT DO NOTHING`);
    },

    /**
     * The people whose work ended, up to `limit`, and forgets those whose
     * message turned out to ask for none.
     */
    async due(limit: number): Promise<SlackFinishTell[]> {
      await db.execute(sql`
        DELETE FROM slack_finish_tells f
        WHERE f.created_at < now() - make_interval(mins => ${UNREAD_MINUTES})
          AND NOT EXISTS (SELECT 1 FROM slack_request_marks m
            WHERE m.agent_id = f.agent_id AND m.team_id = f.team_id
              AND m.channel_id = f.channel_id AND m.ts = f.ts)`);
      return rowsOf<{
        workspace_id: string;
        agent_id: string;
        agent_name: string;
        slack_app_id: string;
        installation_id: string;
        team_id: string;
        channel_id: string;
        ts: string;
        slack_user_id: string;
        session_id: string | null;
        done: boolean;
        answer_ts: string | null;
        answer_thread_ts: string | null;
      }>(
        await db.execute(sql`
          SELECT w.workspace_id, w.agent_id, w.slack_app_id, w.installation_id,
            w.team_id, w.channel_id, w.ts, f.slack_user_id, w.session_id,
            w.wanted = ${DONE} AS done,
            (SELECT a.name FROM agents a WHERE a.id = w.agent_id) AS agent_name,
            answer.slack_ts AS answer_ts, answer.thread_ts AS answer_thread_ts
          FROM (${marksAsTheyStand(db, TOLD_OF)}) w
          JOIN slack_finish_tells f ON f.agent_id = w.agent_id
            AND f.team_id = w.team_id AND f.channel_id = w.channel_id
            AND f.ts = w.ts
          -- The last turn of what the message asked for.
          LEFT JOIN LATERAL (
            SELECT t.sequence, t.ended_at FROM turns t
            WHERE t.session_id = w.session_id
              AND CASE WHEN w.newer THEN t.sequence = w.asked_sequence
                ELSE ${ownTurn(sql.raw("t"))} END
            ORDER BY t.sequence DESC LIMIT 1) last ON true
          LEFT JOIN LATERAL (
            SELECT o.slack_ts, o.thread_ts, o.sources_turn FROM slack_outbox o
            WHERE o.channel_id = w.channel_id AND o.status = 'sent'
              AND o.slack_ts IS NOT NULL
              AND CASE WHEN w.session_id IS NULL
                THEN o.conversation_turn_id = w.conversation_turn_id
                ELSE o.session_id = w.session_id AND o.kind = 'reply'
                  AND o.sources_turn BETWEEN coalesce(w.asked_sequence, 1)
                    AND last.sequence END
            ORDER BY o.seq DESC LIMIT 1) answer ON true
          -- Told once, as the work is done: a review it goes on with later
          -- finds nobody to tell.
          WHERE (w.final OR w.state = '${FOLLOWING}') AND w.wanted IS NOT NULL
            AND (w.wanted <> ${DONE} OR last.sequence IS NULL
              OR last.ended_at IS NULL
              OR answer.sources_turn = last.sequence
              OR last.ended_at < now() - make_interval(mins => ${ANSWER_MINUTES}))
          ORDER BY f.created_at
          LIMIT ${limit}`),
      ).map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        agentName: row.agent_name,
        slackAppId: row.slack_app_id,
        installationId: row.installation_id,
        teamId: row.team_id,
        channelId: row.channel_id,
        ts: row.ts,
        slackUserId: row.slack_user_id,
        sessionId: row.session_id,
        done: row.done,
        result:
          row.answer_ts === null
            ? { ts: row.ts, threadTs: null }
            : { ts: row.answer_ts, threadTs: row.answer_thread_ts },
      }));
    },

    /** Told, or not to be: nothing more is owed the person of this message. */
    async settle(tell: SlackFinishTell): Promise<void> {
      await db.execute(sql`
        DELETE FROM slack_finish_tells
        WHERE agent_id = ${tell.agentId}::uuid AND team_id = ${tell.teamId}
          AND channel_id = ${tell.channelId} AND ts = ${tell.ts}
          AND slack_user_id = ${tell.slackUserId}`);
    },
  };
}
