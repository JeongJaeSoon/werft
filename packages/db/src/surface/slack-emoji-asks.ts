import {
  formatSurfaceRef,
  SLACK_FEATURES,
  type SlackAskRoutine,
  type SlackEmojiAsk,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { threadHidden, topicIdHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  ownTurn,
  sessionCleanedUp,
  turnToldOfUpdate,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyKeyOf } from "./conversation-replies.ts";
import { ASK_MINUTES } from "./handed-posts.ts";
import { slackAppCanSql } from "./slack-app-features.ts";
import { askedSession } from "./slack-request-marks.ts";

/** Whether the `slack_apps` row `app` is told of an emoji put on a message. */
export const hearsEmoji = (app: SQL) =>
  slackAppCanSql(sql`${app}.bot_scopes`, SLACK_FEATURES.quick_asks);

/** The message an emoji asked `agentId` about, of the ask `e` it became. */
export const emojiAboutTs = (e: SQL, agentId: SQL) =>
  sql`(SELECT x.post_ts FROM slack_emoji_asks x
    WHERE x.agent_id = ${agentId} AND x.team_id = ${e}.team_id
      AND x.channel_id = ${e}.channel_id AND x.ts = ${e}.ts LIMIT 1)`;

/** An agent whose app is in a channel. */
export type SlackEmojiAgent = {
  agentId: string;
  name: string;
  slackAppId: string;
  appId: string;
  /** In use there, so a mention of it is heard. */
  callable: boolean;
  /** Its open work is what the thread is bound to. */
  bound: boolean;
};

/** An answer a message has: whose, and which post of its channel. */
export type SlackPostAnswer = { by: "self" | "other"; ts: string | null };

type Post = {
  workspaceId: string;
  teamId: string;
  channelId: string;
};

/** What a person's emoji on a message is looked up and kept by. */
export function createPostgresSlackEmojiStore(db: Database) {
  return {
    /**
     * The agents Slack tells of an emoji in the channel, in one order every one
     * of them reads: those whose app hears emoji, and `self`, which
     * was told.
     */
    async agentsIn(
      input: Post & { threadTs: string; self: string },
    ): Promise<SlackEmojiAgent[]> {
      return rowsOf<{
        agent_id: string;
        name: string;
        slack_app_id: string;
        app_id: string;
        callable: boolean;
        bound: boolean;
      }>(
        await db.execute(sql`
          SELECT a.id AS agent_id, a.name, sa.id AS slack_app_id, sa.app_id,
            bool_or(b.status = 'ready' AND b.mode <> 'off') AS callable,
            EXISTS (
              SELECT 1 FROM session_links l
              WHERE l.installation_id = i.id
                AND l.surface_ref = ${formatSurfaceRef(input.channelId, input.threadTs)}
                AND l.session_id IS NOT NULL
                AND l.closed_at IS NULL AND l.revoked_at IS NULL) AS bound
          FROM surface_bindings b
          JOIN slack_installations i ON i.id = b.installation_id
            AND i.team_id = ${input.teamId} AND i.status = 'verified'
          JOIN agents a ON a.id = b.agent_id AND a.status <> 'archived'
          JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = a.id
          WHERE b.workspace_id = ${input.workspaceId}::uuid
            AND b.external_surface_id = ${input.channelId}
            AND b.status IN ('ready', 'pending_approval')
            AND (a.id = ${input.self}::uuid
              OR ${hearsEmoji(sql`sa`)})
          GROUP BY a.id, a.name, sa.id, sa.app_id, i.id
          ORDER BY a.id`),
      ).map((row) => ({
        agentId: row.agent_id,
        name: row.name,
        slackAppId: row.slack_app_id,
        appId: row.app_id,
        callable: row.callable,
        bound: row.bound,
      }));
    },

    /**
     * Makes the emoji the agent's ask, once per message and emoji: false when
     * one like it became work already, whoever put it on. One that came to
     * nothing (a person not let in, a failure) gives way to this one.
     */
    claim(
      input: Post & {
        postTs: string;
        ask: SlackEmojiAsk;
        ts: string;
        agentId: string;
      },
    ): Promise<boolean> {
      const key = sql`workspace_id = ${input.workspaceId}::uuid
        AND team_id = ${input.teamId} AND channel_id = ${input.channelId}
        AND post_ts = ${input.postTs} AND ask = ${input.ask}`;
      return db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO slack_emoji_asks (
            workspace_id, team_id, channel_id, post_ts, ask, ts, agent_id)
          VALUES (${input.workspaceId}::uuid, ${input.teamId},
            ${input.channelId}, ${input.postTs}, ${input.ask}, ${input.ts},
            ${input.agentId}::uuid)
          ON CONFLICT DO NOTHING`);
        const [held] = rowsOf<{
          ts: string;
          agent_id: string;
          stale: boolean;
        }>(
          await tx.execute(sql`
            SELECT ts, agent_id,
              created_at < now() - make_interval(mins => ${ASK_MINUTES}) AS stale
            FROM slack_emoji_asks WHERE ${key} FOR UPDATE`),
        );
        if (held === undefined) return false;
        if (held.ts === input.ts && held.agent_id === input.agentId) {
          return true;
        }
        // One agent's asks of a message are taken one after another; another
        // agent may still be on its way to making this one work.
        if (held.agent_id !== input.agentId && !held.stale) return false;
        const [taken] = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_engagements e
            WHERE e.agent_id = ${held.agent_id}::uuid
              AND e.team_id = ${input.teamId}
              AND e.channel_id = ${input.channelId} AND e.ts = ${held.ts}`),
        );
        if (taken !== undefined) return false;
        await tx.execute(sql`
          UPDATE slack_emoji_asks SET ts = ${input.ts},
            agent_id = ${input.agentId}::uuid, created_at = now()
          WHERE ${key}`);
        return true;
      });
    },

    /**
     * The last answer the message has in its channel, asked for or not: the
     * agent's own or another's. `sending`: one is on its way to Slack now. Work
     * that failed, was stopped or still goes on has none. Read once the ask
     * `ts` is claimed, as no answer no one asked for goes from then on.
     */
    async answeredBy(
      input: Post & { postTs: string; ts: string; agentId: string },
    ): Promise<SlackPostAnswer | "sending" | null> {
      const rows = rowsOf<{
        self: boolean;
        sending: boolean;
        slack_ts: string | null;
      }>(
        await db.execute(sql`
          WITH asked AS (
            SELECT e.agent_id, e.conversation_turn_id, e.ts,
              ${askedSession(sql`i.id`)} AS session_id
            FROM conversation_engagements e
            JOIN slack_apps sa ON sa.agent_id = e.agent_id
            JOIN slack_installations i ON i.app_id = sa.app_id
              AND i.team_id = e.team_id
            WHERE e.workspace_id = ${input.workspaceId}::uuid
              AND e.team_id = ${input.teamId}
              AND e.channel_id = ${input.channelId}
              AND e.ts <> ${input.ts}
              AND e.ts IN (SELECT ${input.postTs}::text UNION ALL
                SELECT x.ts FROM slack_emoji_asks x
                WHERE x.workspace_id = ${input.workspaceId}::uuid
                  AND x.team_id = ${input.teamId}
                  AND x.channel_id = ${input.channelId}
                  AND x.post_ts = ${input.postTs})
          ), answers AS (
            SELECT o.id FROM (
              SELECT j.turn_id FROM agents a
              JOIN conversation_judgments j ON j.agent_id = a.id
                AND j.slack_team_id = ${input.teamId}
                AND j.slack_channel_id = ${input.channelId}
                AND j.target_ts = ${input.postTs} AND j.turn_id IS NOT NULL
              WHERE a.workspace_id = ${input.workspaceId}::uuid
              UNION
              SELECT conversation_turn_id FROM asked
              WHERE conversation_turn_id IS NOT NULL
            ) said
            JOIN slack_outbox o ON o.dedupe_key = ${replyKeyOf(sql`said.turn_id`)}
            WHERE NOT ${topicIdHidden(sql`(SELECT t.topic_id
              FROM conversation_turns t WHERE t.id = said.turn_id)`)}
            UNION
            SELECT answer.id FROM asked
            CROSS JOIN LATERAL (
              SELECT coalesce((SELECT t.sequence FROM turns t
                WHERE t.session_id = asked.session_id
                  AND t.slack_message->>'ts' = asked.ts
                ORDER BY t.sequence LIMIT 1), 1) AS sequence) first
            -- The last turn of what the message asked for: the one before
            -- another message asked for more.
            CROSS JOIN LATERAL (
              SELECT t.sequence, t.status FROM turns t
              WHERE t.session_id = asked.session_id
                AND ${ownTurn(sql.raw("t"))}
                AND t.sequence >= first.sequence
                AND t.sequence < coalesce((SELECT min(later.sequence)
                  FROM turns later WHERE later.session_id = asked.session_id
                    AND later.sequence > first.sequence
                    AND later.slack_message IS NOT NULL), 2147483647)
              ORDER BY t.sequence DESC LIMIT 1) last
            CROSS JOIN LATERAL (
              SELECT o.id FROM slack_outbox o
              WHERE o.session_id = asked.session_id AND o.kind = 'reply'
                AND o.sources_turn BETWEEN first.sequence AND last.sequence
                AND o.status IN ('sent', 'sending')
              ORDER BY o.seq DESC LIMIT 1) answer
            WHERE last.status = 'completed'
              AND NOT ${sessionCleanedUp(sql`asked.session_id`)}
          )
          SELECT o.agent_id = ${input.agentId}::uuid AS self,
            o.status = 'sending' AS sending, o.slack_ts
          FROM answers JOIN slack_outbox o ON o.id = answers.id
          WHERE o.channel_id = ${input.channelId}
            AND (o.status = 'sent'
              OR (o.status = 'sending' AND o.lease_expires_at > now()))
            AND NOT EXISTS (
              SELECT 1 FROM deleted_sources d
              WHERE d.workspace_id = ${input.workspaceId}::uuid
                AND d.team_id = ${input.teamId}
                AND d.channel_id = o.channel_id AND d.ts = o.slack_ts)
          ORDER BY o.slack_ts::numeric DESC NULLS LAST`),
      );
      if (rows.some((row) => row.sending)) return "sending";
      const [last] = rows;
      return last === undefined
        ? null
        : { by: last.self ? "self" : "other", ts: last.slack_ts };
    },

    /**
     * How the routine the agent last drafted in the thread stands, by a card
     * of a conversation's turn or of a session's. One no guest is to know of
     * is left out, and of one that posts elsewhere only that it was started
     * is told: who reads this thread may not see that place.
     */
    async routineAt(
      input: Post & { threadTs: string; agentId: string },
    ): Promise<SlackAskRoutine | null> {
      const [row] = rowsOf<{ state: SlackAskRoutine }>(
        await db.execute(sql`
          WITH topics AS (
            SELECT tp.id FROM conversation_topics tp
            WHERE tp.workspace_id = ${input.workspaceId}::uuid
              AND tp.agent_id = ${input.agentId}::uuid
              AND tp.slack_team_id = ${input.teamId}
              AND tp.slack_channel_id = ${input.channelId}
              AND tp.slack_thread_ts = ${input.threadTs}
          ), asked AS (
            -- A message of a DM's talk has no thread of its own.
            SELECT e.conversation_turn_id AS id FROM conversation_engagements e
            JOIN conversation_turns t ON t.id = e.conversation_turn_id
            WHERE e.agent_id = ${input.agentId}::uuid
              AND e.team_id = ${input.teamId}
              AND e.channel_id = ${input.channelId}
              AND e.ts = ${input.threadTs}
              AND NOT ${topicIdHidden(sql`t.topic_id`)}
          ), drafted AS (
            SELECT p.opened_at AS at, p.routine_id,
              p.state = 'expired' OR p.expires_at <= now() AS over,
              ${turnToldOfUpdate(sql`p.turn_id`)} AS kept
            FROM routine_proposals p
            WHERE p.topic_id IN (SELECT id FROM topics)
              OR p.turn_id IN (SELECT id FROM asked)
            UNION ALL
            SELECT c.created_at, c.routine_id, false, c.closed_to_guests
            FROM routine_cards c
            WHERE c.act = 'make' AND c.agent_id = ${input.agentId}::uuid
              AND (c.topic_id IN (SELECT id FROM topics)
                OR c.turn_id IN (SELECT id FROM asked)
                OR c.session_id IN (
                  SELECT l.session_id FROM session_links l
                  JOIN slack_installations i ON i.id = l.installation_id
                  WHERE l.agent_id = ${input.agentId}::uuid
                    AND l.role = 'primary' AND i.team_id = ${input.teamId}
                    AND l.surface_ref = ${formatSurfaceRef(input.channelId, input.threadTs)}))
          )
          SELECT CASE
              WHEN r.id IS NULL AND d.over THEN 'expired'
              WHEN r.id IS NULL THEN 'draft'
              WHEN r.channel_id IS DISTINCT FROM ${input.channelId} THEN 'unseen'
              ELSE r.state END AS state
          FROM drafted d LEFT JOIN routines r ON r.id = d.routine_id
          WHERE NOT d.kept AND r.told_updates IS NULL
            AND NOT ${threadHidden({
              workspaceId: sql`${input.workspaceId}::uuid`,
              teamId: sql`${input.teamId}`,
              channelId: sql`${input.channelId}`,
              threadTs: sql`${input.threadTs}`,
            })}
          ORDER BY d.at DESC LIMIT 1`),
      );
      return row?.state ?? null;
    },

    /**
     * The thread of the work a stop on the message is for: the message is the
     * agent's progress message there, or one that asked it for the work. Null
     * for any other message.
     */
    async stopThread(
      input: Post & { agentId: string; installationId: string; ts: string },
    ): Promise<string | null> {
      const [row] = rowsOf<{ thread_ts: string }>(
        await db.execute(sql`
          SELECT l.thread_id AS thread_ts FROM (
            SELECT o.session_id FROM slack_outbox o
            WHERE o.workspace_id = ${input.workspaceId}::uuid
              AND o.channel_id = ${input.channelId}
              AND o.slack_ts = ${input.ts}
              AND o.installation_id = ${input.installationId}::uuid
              AND o.kind = 'progress'
            UNION ALL
            SELECT ${askedSession(sql`${input.installationId}::uuid`)}
            FROM conversation_engagements e
            WHERE e.agent_id = ${input.agentId}::uuid
              AND e.team_id = ${input.teamId}
              AND e.channel_id = ${input.channelId}
              AND e.ts IN (SELECT ${input.ts}::text UNION ALL
                SELECT x.ts FROM slack_emoji_asks x
                WHERE x.workspace_id = ${input.workspaceId}::uuid
                  AND x.team_id = ${input.teamId}
                  AND x.channel_id = ${input.channelId}
                  AND x.post_ts = ${input.ts}
                  AND x.agent_id = ${input.agentId}::uuid)
          ) work
          JOIN session_links l ON l.session_id = work.session_id
            AND l.installation_id = ${input.installationId}::uuid
            AND l.channel_id = ${input.channelId}
            AND l.closed_at IS NULL AND l.revoked_at IS NULL
          LIMIT 1`),
      );
      return row?.thread_ts ?? null;
    },
  };
}

export type SlackEmojiStore = ReturnType<typeof createPostgresSlackEmojiStore>;
