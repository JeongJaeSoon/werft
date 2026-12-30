import type { GetAgentSpokeFirstResponse } from "@werft-ai/contracts";
import {
  type SpokeFirstStore,
  SURFACE_OUTBOX_KIND_TABLE,
  type SurfaceOutboxKind,
  surfaceOutboxFrom,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { conversationSeenBy } from "../access-control/index.ts";
import { threadHidden } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sqlList } from "../schema-shared.ts";
import { rowsOf } from "../statement-rows.ts";
import { replyKeyOf } from "./conversation-replies.ts";

// The kinds that go out as posts in the agent's own words.
const OWN_WORDS = sql.raw(
  sqlList(
    (Object.keys(SURFACE_OUTBOX_KIND_TABLE) as SurfaceOutboxKind[]).filter(
      (kind) =>
        SURFACE_OUTBOX_KIND_TABLE[kind].aiLabelled &&
        surfaceOutboxFrom({ kind, body: {} }) === "agent",
    ),
  ),
);

/**
 * Counted from what is kept anyway: the posts of the judgments that spoke
 * unasked and of look-arounds, what people wrote in their threads, and what
 * was set there since.
 */
export function createPostgresSpokeFirstStore(db: Database): SpokeFirstStore {
  return {
    async counts({ workspaceId, agentId, viewer, windowDays }) {
      const since = sql`now() - ${windowDays} * interval '1 day'`;
      // A public channel shows before the agent has a conversation there; one
      // with no conversation the viewer is in stays closed.
      const channelSeen = (teamId: SQL, channelId: SQL) =>
        sql`EXISTS (SELECT 1 FROM (
          SELECT cv.id, a.workspace_id, a.id AS agent_id, 'channel' AS kind,
            ${teamId} AS team_id, ${channelId} AS channel_id,
            NULL::uuid AS person_user_id
          FROM agents a LEFT JOIN conversations cv
            ON cv.workspace_id = a.workspace_id AND cv.agent_id = a.id
              AND cv.kind = 'channel' AND cv.team_id = ${teamId}
              AND cv.channel_id = ${channelId}
          WHERE a.workspace_id = ${workspaceId}::uuid
            AND a.id = ${agentId}::uuid) c
          WHERE ${conversationSeenBy(viewer, sql`c`)})`;
      const [row] = rowsOf<
        NonNullable<GetAgentSpokeFirstResponse["counts"]> & { listed: boolean }
      >(
        await db.execute(sql`
          WITH bound AS (
            SELECT b.installation_id, b.external_surface_id AS channel_id,
              b.listen, b.listen_changed_at
            FROM surface_bindings b
            JOIN slack_installations i ON i.id = b.installation_id
            WHERE b.workspace_id = ${workspaceId}::uuid
              AND b.agent_id = ${agentId}::uuid AND b.revoked_at IS NULL
              AND b.surface_kind IN ('public_channel', 'private_channel')
              AND b.membership = 'joined'
              AND ${channelSeen(sql`i.team_id`, sql`b.external_surface_id`)}
          ), unasked AS (
            SELECT unnest(ARRAY[${replyKeyOf(sql`j.turn_id`)},
              'task_proposal:' || j.turn_id, 'routine_proposal:' || j.turn_id
              ]) AS key
            FROM conversation_judgments j
            WHERE j.workspace_id = ${workspaceId}::uuid
              AND j.agent_id = ${agentId}::uuid AND j.grade = 'buffer_m1'
              AND j.turn_id IS NOT NULL AND j.judged_at > ${since}
            UNION SELECT unnest(ARRAY['look_around_post:' || p.routine_run_id,
              'look_around_proposal:' || p.id])
            FROM task_proposals p
            WHERE p.workspace_id = ${workspaceId}::uuid
              AND p.agent_id = ${agentId}::uuid
              AND p.source_kind = 'look_around' AND p.opened_at > ${since}
          ), posts AS MATERIALIZED (
            SELECT o.slack_app_id, o.installation_id, o.channel_id, o.slack_ts,
              i.team_id, COALESCE(NULLIF(o.thread_ts, ''), o.slack_ts) AS thread
            -- OFFSET 0, here and below: one look-up a post by its index, not a
            -- join over all the app ever posted.
            FROM unasked CROSS JOIN LATERAL (SELECT * FROM slack_outbox
              WHERE dedupe_key = unasked.key OFFSET 0) o
            JOIN slack_installations i ON i.id = o.installation_id
            WHERE o.status = 'sent' AND o.slack_ts IS NOT NULL
              AND o.body ->> 'look' IS DISTINCT FROM 'notice'
          ), first AS MATERIALIZED (
            SELECT s.*, to_timestamp(s.slack_ts::double precision) AS at
            FROM posts s
            WHERE ${channelSeen(sql`s.team_id`, sql`s.channel_id`)}
              -- It was talking there already.
              AND NOT EXISTS (SELECT 1 FROM slack_outbox e
                WHERE e.installation_id = s.installation_id
                  AND e.channel_id = s.channel_id AND e.status = 'sent'
                  AND e.slack_ts >= s.thread AND e.slack_ts < s.slack_ts
                  AND s.thread IN (e.thread_ts, e.slack_ts)
                  AND e.kind IN (${OWN_WORDS})
                  AND e.body ->> 'look' IS DISTINCT FROM 'notice'
                OFFSET 0)
              AND NOT EXISTS (SELECT 1 FROM deleted_sources d
                WHERE d.workspace_id = ${workspaceId}::uuid
                  AND d.team_id = s.team_id AND d.channel_id = s.channel_id
                  AND d.ts = s.slack_ts)
              AND NOT ${threadHidden({
                workspaceId: sql`${workspaceId}::uuid`,
                teamId: sql`s.team_id`,
                channelId: sql`s.channel_id`,
                threadTs: sql`s.thread`,
              })}
          ), mutes AS MATERIALIZED (
            SELECT m.installation_id, m.channel_id, m.thread_ts AS thread,
              max(m.slack_ts) AS slack_ts
            FROM slack_outbox m
            WHERE m.installation_id IN (SELECT installation_id FROM first)
              AND m.kind = 'failure_notice' AND m.body ->> 'tells' = 'muteOn'
            GROUP BY 1, 2, 3
          )
          SELECT EXISTS (SELECT 1 FROM bound) AS listed,
            (SELECT count(*) FROM first)::int AS spoke_first,
            (SELECT count(*) FROM first f
              WHERE EXISTS (SELECT 1 FROM slack_inbound_events e
                WHERE e.conversation_key =
                    f.slack_app_id || ':' || f.channel_id || ':' || f.thread
                  AND e.received_at > f.at
                  AND e.event_type IN ('message', 'app_mention')
                  AND e.from_bot IS NOT TRUE
                  AND e.author_user_id IS NOT NULL))::int AS answered,
            ((SELECT count(*) FROM first f
              JOIN mutes m USING (installation_id, channel_id, thread)
              WHERE m.slack_ts > f.slack_ts)
            + (SELECT count(*) FROM bound b
              WHERE b.listen = 'mention' AND EXISTS (SELECT 1 FROM first f
                WHERE f.installation_id = b.installation_id
                  AND f.channel_id = b.channel_id
                  AND f.at < b.listen_changed_at)))::int AS quieted`),
      );
      return row?.listed
        ? {
            spoke_first: row.spoke_first,
            answered: row.answered,
            quieted: row.quieted,
          }
        : null;
    },
  };
}
