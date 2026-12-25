import {
  type AnswerChannelsRead,
  CHANNEL_HISTORY_DEFAULT_DAYS,
  CHANNEL_HISTORY_DEFAULT_POSTS,
  type ChannelReadMethod,
  type ConversationId,
  type ConversationTurnChannelReads,
  type ConversationTurnId,
  channelHistoryDaysSchema,
  channelHistoryPostsSchema,
} from "@werft-ai/contracts";
import type {
  ChannelReadStore,
  ChannelReadWithheld,
  ConversationViewer,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { channelKindOf, conversationSeenBy } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { expireRoutineProposalOf } from "../routines/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationTurnLocale } from "../surface/index.ts";
import { wasRead } from "./input-texts.ts";
import {
  type ToolTurnRow,
  toolTurnColumns,
  toolTurnOf,
  toolTurnTables,
} from "./tool-turn.ts";
import { wokenTurns } from "./turn-asks.ts";

/**
 * A turn's channel reads for a reader of its detail. One of a channel the
 * reader may not see is counted and not told; one that names no channel says
 * nothing of any.
 */
export async function turnChannelReads(
  db: Database,
  turnId: ConversationTurnId,
  viewer: ConversationViewer,
): Promise<ConversationTurnChannelReads> {
  const rows = rowsOf<{
    channel_id: string | null;
    channel_name: string | null;
    method: string;
    since: Date | string | null;
    until: Date | string | null;
    posts: number;
    refused: string | null;
    read_at: Date | string;
    seen: boolean;
  }>(
    await db.execute(sql`
      SELECT r.channel_id, r.channel_name, r.method, r.since, r.until,
        r.posts, r.refused, r.read_at,
        r.channel_id IS NULL OR ${conversationSeenBy(viewer, sql`x`)} AS seen
      FROM conversation_turn_channel_reads r
      JOIN conversation_turns t ON t.id = r.turn_id
      CROSS JOIN LATERAL (
        SELECT 'channel' AS kind, t.workspace_id, t.agent_id, r.team_id,
          r.channel_id, NULL::uuid AS person_user_id,
          (SELECT c.id FROM conversations c
            WHERE c.workspace_id = t.workspace_id AND c.agent_id = t.agent_id
              AND c.team_id = r.team_id AND c.channel_id = r.channel_id) AS id
      ) x
      WHERE r.turn_id = ${turnId}::uuid
      ORDER BY r.read_at, r.channel_id, r.method, r.refused`),
  );
  const iso = (at: Date | string | null) =>
    at === null ? null : new Date(at).toISOString();
  const seen = rows.filter((row) => row.seen);
  return {
    items: seen.map((row) => ({
      channel:
        row.channel_id === null
          ? null
          : { id: row.channel_id, name: row.channel_name },
      method: row.method,
      since: iso(row.since),
      until: iso(row.until),
      posts: row.posts,
      refused: row.refused,
      read_at: new Date(row.read_at).toISOString(),
    })),
    hidden: rows.length - seen.length,
  };
}

/**
 * The channels each turn's answer was made from, for the line under it: the
 * others it read, and any a search found posts in, its own too. A turn with
 * neither is not in the map: a read refused, one that found nothing, and one
 * withheld made no part of it.
 */
export async function answerChannelsRead(
  db: Database,
  turnIds: readonly ConversationTurnId[],
): Promise<Map<ConversationTurnId, AnswerChannelsRead>> {
  if (turnIds.length === 0) return new Map();
  const rows = rowsOf<{
    turn_id: ConversationTurnId;
    id: string;
    name: string | null;
    days: number | null;
    read_at: Date | string;
  }>(
    // The period is told from the read back; a few minutes are no day more.
    await db.execute(sql`
      SELECT r.turn_id, r.channel_id AS id, r.channel_name AS name, r.read_at,
        CASE WHEN r.method = 'history' THEN GREATEST(1, ceil(
          extract(epoch FROM r.read_at - r.since) / 86400 - 0.01))::int
        END AS days
      FROM conversation_turn_channel_reads r
      JOIN conversation_turns t ON t.id = r.turn_id
      JOIN conversations c ON c.id = t.conversation_id
      WHERE r.turn_id = ANY(${`{${turnIds.join(",")}}`}::uuid[])
        AND r.refused IS NULL AND r.posts > 0
        AND (r.method = 'search'
          OR r.channel_id IS DISTINCT FROM c.channel_id)
      ORDER BY r.read_at, r.channel_id`),
  );
  const read = new Map<ConversationTurnId, AnswerChannelsRead>();
  for (const { turn_id: turnId, id, name, days, read_at } of rows) {
    const line = read.get(turnId) ?? { history: [], search: [] };
    if (days === null) {
      line.search.push({ id, name });
      line.found_at ??= new Date(read_at).toISOString();
    } else line.history.push({ id, name, days });
    read.set(turnId, line);
  }
  return read;
}

export function createPostgresChannelReadStore(db: Database): ChannelReadStore {
  return {
    async agentChannel({ turn, channelId, viewer }) {
      // Judged on the binding and its install: the channel may have no
      // conversation yet, and asking makes none.
      const [row] = rowsOf<{
        installation_id: string;
        team_id: string;
        channel_id: string;
        id: ConversationId | null;
        private: boolean;
        joined: boolean;
        on: boolean;
        external_shared: boolean;
        external_shared_at: Date | string | null;
        seen: boolean;
      }>(
        await db.execute(sql`
          SELECT x.installation_id, x.team_id, x.channel_id, x.id,
            ${channelKindOf(sql`x`)} IS DISTINCT FROM 'public_channel'
              AS private,
            x.joined, x.on, x.external_shared, x.external_shared_at,
            ${
              viewer === null
                ? sql`false`
                : sql`COALESCE(${conversationSeenBy(viewer, sql`x`)}, false)`
            } AS seen
          FROM (
            SELECT 'channel' AS kind, b.workspace_id, b.agent_id, i.team_id,
              b.external_surface_id AS channel_id,
              NULL::uuid AS person_user_id, c.id, b.installation_id,
              b.external_shared, b.external_shared_at,
              b.status = 'ready' AND b.membership IS NOT DISTINCT FROM 'joined'
                AND COALESCE(c.channel_state, 'active') = 'active' AS joined,
              b.mode = 'on' AND b.listen <> 'off' AS on
            FROM surface_bindings b
            JOIN slack_installations i ON i.id = b.installation_id
              AND i.workspace_id = b.workspace_id
            JOIN agents a ON a.id = b.agent_id
            LEFT JOIN conversations c ON c.workspace_id = b.workspace_id
              AND c.agent_id = b.agent_id AND c.team_id = i.team_id
              AND c.channel_id = b.external_surface_id
            WHERE b.workspace_id = ${turn.workspaceId}::uuid
              AND b.agent_id = ${turn.agentId}::uuid
              AND b.surface = 'slack'
              AND b.external_surface_id = ${channelId}
              AND b.revoked_at IS NULL
              AND i.status = 'verified' AND a.status = 'active'
              AND ${
                turn.installationId === null
                  ? sql`true`
                  : sql`i.id = ${turn.installationId}::uuid`
              }
          ) x
          LIMIT 1`),
      );
      if (row === undefined) return null;
      return {
        installationId: row.installation_id,
        teamId: row.team_id,
        channelId: row.channel_id,
        conversationId: row.id,
        private: row.private,
        joined: row.joined,
        on: row.on,
        externalShared: row.external_shared,
        sharingObservedAt:
          row.external_shared_at === null
            ? null
            : new Date(row.external_shared_at),
        seen: row.seen,
      };
    },

    async teamOf({ workspaceId, agentId, installationId }) {
      const [row] = rowsOf<{ team_id: string }>(
        await db.execute(sql`
          SELECT i.team_id FROM slack_installations i
          JOIN slack_apps sa ON sa.app_id = i.app_id
            AND sa.workspace_id = i.workspace_id
          WHERE i.workspace_id = ${workspaceId}::uuid
            AND sa.agent_id = ${agentId}::uuid AND i.status = 'verified'
            AND ${
              installationId === null
                ? sql`true`
                : sql`i.id = ${installationId}::uuid`
            }
          LIMIT 1`),
      );
      return row?.team_id ?? null;
    },

    async historyOf(workspaceId) {
      const [row] = rowsOf<{ days: unknown; posts: unknown }>(
        await db.execute(sql`
          SELECT settings -> 'channel_history_days' AS days,
            settings -> 'channel_history_posts' AS posts
          FROM workspaces WHERE id = ${workspaceId}::uuid`),
      );
      return {
        days: channelHistoryDaysSchema
          .catch(CHANNEL_HISTORY_DEFAULT_DAYS)
          .parse(row?.days),
        posts: channelHistoryPostsSchema
          .catch(CHANNEL_HISTORY_DEFAULT_POSTS)
          .parse(row?.posts),
      };
    },

    async searchOf({ turnId }) {
      const [row] = rowsOf<{
        on: boolean;
        pass: string | null;
        limited: boolean;
      }>(
        await db.execute(sql`
          SELECT NOT a.channel_search_off
              AND COALESCE(w.settings -> 'channel_search', 'true'::jsonb)
                = 'true'::jsonb AS on,
            q.search_pass AS pass,
            EXISTS (SELECT 1 FROM conversation_turn_channel_reads r
              WHERE r.turn_id = t.id AND r.refused = 'search_rate_limited')
              AS limited
          FROM conversation_turns t
          JOIN agents a ON a.id = t.agent_id
          JOIN workspaces w ON w.id = t.workspace_id
          LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
            AND q.state = 'leased'
          WHERE t.id = ${turnId}::uuid AND t.state = 'running'`),
      );
      return {
        on: row?.on ?? false,
        pass: row?.pass ?? null,
        rateLimited: row?.limited ?? false,
      };
    },

    record(turnId, { channel, method, since, until, posts, refused }) {
      return db.transaction(async (tx) => {
        // As a repository read is kept: held against the turn's end.
        const running = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_turns
            WHERE id = ${turnId}::uuid AND state = 'running'
            FOR SHARE`),
        );
        if (running.length === 0) return "turn_ended";
        await tx.execute(sql`
          INSERT INTO conversation_turn_channel_reads AS r
            (turn_id, team_id, channel_id, channel_name, method, since, until,
              posts, refused)
          VALUES (${turnId}::uuid, ${channel?.teamId ?? null},
            ${channel?.id ?? null}, ${channel?.name ?? null}, ${method},
            ${since?.toISOString() ?? null}::timestamptz,
            ${until?.toISOString() ?? null}::timestamptz, ${posts}, ${refused})
          ON CONFLICT ON CONSTRAINT conversation_turn_channel_reads_channel_key
          DO UPDATE SET
            channel_name = COALESCE(EXCLUDED.channel_name, r.channel_name),
            since = LEAST(r.since, EXCLUDED.since),
            until = GREATEST(r.until, EXCLUDED.until),
            posts = r.posts + EXCLUDED.posts`);
        return "recorded";
      });
    },

    async channelsRead(turnId) {
      const rows = rowsOf<{
        channel_id: string;
        channel_name: string | null;
        method: ChannelReadMethod;
        refused: ChannelReadWithheld | null;
        read_at: Date | string;
        age_ms: number;
      }>(
        await db.execute(sql`
          SELECT channel_id, channel_name, method, refused, read_at,
            (extract(epoch FROM now() - read_at) * 1000)::float8 AS age_ms
          FROM conversation_turn_channel_reads
          WHERE turn_id = ${turnId}::uuid
            AND ${wasRead(sql`refused`)}`),
      );
      return (
        rows.find((row) => row.refused !== null)?.refused ??
        rows.map((row) => ({
          channelId: row.channel_id,
          channelName: row.channel_name,
          method: row.method,
          readAt: new Date(row.read_at),
          ageMs: row.age_ms,
        }))
      );
    },

    withhold(turnId, why, said) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE conversation_turn_channel_reads SET refused = ${why}
          WHERE turn_id = ${turnId}::uuid AND refused IS NULL`);
        // Decided already, its words stand nowhere else either: not where
        // the console shows its answer, nor behind a [Start].
        await tx.execute(sql`
          UPDATE conversation_turns
          SET answer_text = ${said.text}, decision_reason = ${said.reason}
          WHERE id = ${turnId}::uuid AND answer_text IS NOT NULL`);
        await tx.execute(sql`
          UPDATE task_proposals SET state = 'expired', ended_at = now()
          WHERE turn_id = ${turnId}::uuid AND state = 'open'`);
        await expireRoutineProposalOf(tx, turnId);
      });
    },

    // A turn that handed work woke tells what was read for the person who
    // asked first: it is judged by what they may read.
    async turnOf(turnId) {
      const [row] = rowsOf<ToolTurnRow & { handed_for: string | null }>(
        await db.execute(sql`
          SELECT ${toolTurnColumns()},
            (SELECT woke.asked_by_id FROM ${wokenTurns} woke
              WHERE woke.turn_id = t.id AND woke.method = 'handoff_turn')
              AS handed_for
          FROM ${toolTurnTables}
          WHERE t.id = ${turnId}::uuid`),
      );
      if (row === undefined) return null;
      const turn = toolTurnOf(turnId, row);
      return row.handed_for === null
        ? turn
        : { ...turn, requester: { kind: "user", id: row.handed_for } };
    },

    localeOf(turnId) {
      return conversationTurnLocale(db, turnId);
    },
  };
}
