import { DEFAULT_USER_LOCALE, type UserLocale } from "@werft-ai/contracts";
import {
  type PublishNoticeStore,
  publishNoticeKey,
  type SurfaceOutboxBody,
} from "@werft-ai/platform";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackApps } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { hearsEmoji } from "./slack-emoji-asks.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * The joins from agent `a` to its own installed Slack app `sa`, its bot
 * identity `ai` and the install `i` it posts through (in a Slack team).
 */
export const agentSlackInstall = sql`
  JOIN slack_apps sa ON sa.workspace_id = a.workspace_id
    AND sa.agent_id = a.id AND sa.kind = 'agent' AND sa.state = 'created'
    AND sa.bot_token_ref IS NOT NULL
  JOIN agent_identities ai ON ai.workspace_id = a.workspace_id
    AND ai.agent_id = a.id AND ai.provider = 'slack_bot'
    AND ai.status = 'active'
  JOIN slack_installations i ON i.id = ai.installation_id
    AND i.app_id = sa.app_id AND i.status <> 'revoked'
    AND i.team_id IS NOT NULL`;

// With the agent as `a`: no `publish_notice` row (sent, waiting, or failed
// for good) stands under the agent's key, and no channel introduction row
// that any of the agent's apps, a deleted one included, marked carries the
// notice, unless that row failed or was voided by a delete, which leaves the
// notice owed again. A mark whose row is gone still counts: whoever deletes a
// row that never went out takes its mark back (`uncarryNotices`).
const noticeUnsent = sql`NOT EXISTS (
  SELECT 1 FROM slack_outbox o
  WHERE o.dedupe_key = ${publishNoticeKey("")} || lower(a.id::text))`;
const noticeUncarried = sql`NOT EXISTS (
  SELECT 1 FROM slack_apps ca
  LEFT JOIN slack_outbox c ON c.dedupe_key = ca.notice_outbox_key
  WHERE ca.workspace_id = a.workspace_id AND ca.agent_id = a.id
    AND ca.notice_outbox_key IS NOT NULL
    AND (c.id IS NULL OR c.status NOT IN ('failed', 'voided_by_delete')))`;

/**
 * Locks the agent's own app row, which the notice and the introduction that
 * may carry it both take before they read whether it is owed, so only one of
 * them puts the card up. The caller holds the agent's row already, as the
 * archive and the app's delete take it ahead of the app, and takes no binding
 * lock before this one, as that delete takes the app ahead of the bindings.
 * Its owed check is a statement of its own after this one.
 */
export async function lockNoticeApp(tx: Database, agentId: string) {
  await tx.execute(sql`
    SELECT id FROM slack_apps
    WHERE agent_id = ${agentId}::uuid AND kind = 'agent' AND state = 'created'
    FOR NO KEY UPDATE`);
}

/**
 * The publish part a channel introduction to `channelId` carries, if its
 * agent's notice is owed there: the agent's team names that channel and
 * nothing carries or has sent the notice. Locks the app first, see
 * `lockNoticeApp`. Null when the introduction carries nothing.
 */
export async function carriedPublishPart(
  tx: Database,
  intro: { agentId: string; channelId: string; installationId: string },
): Promise<{
  appId: string;
  publish: NonNullable<SurfaceOutboxBody["publish"]>;
} | null> {
  await lockNoticeApp(tx, intro.agentId);
  const [row] = rowsOf<{
    app_id: string;
    agent_name: string;
    agent_summary: string | null;
    emoji: boolean;
    publisher_name: string | null;
    team_name: string;
  }>(
    await tx.execute(sql`
      SELECT sa.id AS app_id, a.name AS agent_name,
             a.description AS agent_summary, pu.display_name AS publisher_name,
             t.name AS team_name, ${hearsEmoji(sql`sa`)} AS emoji
      FROM agents a
      JOIN member_teams t ON t.id = a.managing_team_id
      JOIN agent_releases r ON r.id = a.active_release_id
      LEFT JOIN users pu ON pu.id = r.created_by
      JOIN slack_apps sa ON sa.workspace_id = a.workspace_id
        AND sa.agent_id = a.id AND sa.kind = 'agent' AND sa.state = 'created'
      JOIN slack_installations i ON i.id = ${intro.installationId}::uuid
        AND i.app_id = sa.app_id
      WHERE a.id = ${intro.agentId}::uuid
        AND a.status = 'active' AND a.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND t.managing_slack_channel_id = ${intro.channelId}
        AND ${noticeUnsent} AND ${noticeUncarried}`),
  );
  if (row === undefined) return null;
  return {
    appId: row.app_id,
    publish: {
      agent_name: row.agent_name,
      agent_summary: row.agent_summary,
      ...(row.emoji ? { emoji: true as const } : {}),
      publisher_name: row.publisher_name,
      team_name: row.team_name,
    },
  };
}

/** Records that the introduction row under `dedupeKey` carries the notice. */
export async function markNoticeCarried(
  tx: Database,
  appId: string,
  dedupeKey: string,
) {
  await tx
    .update(slackApps)
    .set({ noticeOutboxKey: dedupeKey })
    .where(eq(slackApps.id, appId));
}

/**
 * Takes back the marks of introduction rows deleted before they went out, so
 * the notice they carried is owed again. The caller holds `lockNoticeApp`.
 */
export async function uncarryNotices(
  tx: Database,
  agentId: string,
  dedupeKeys: string[],
) {
  if (dedupeKeys.length === 0) return;
  await tx
    .update(slackApps)
    .set({ noticeOutboxKey: null })
    .where(
      and(
        eq(slackApps.agentId, agentId),
        inArray(slackApps.noticeOutboxKey, dedupeKeys),
      ),
    );
}

/**
 * The agents whose publish notice is owed, read from the database alone: a
 * live, published agent whose managing team names a channel, with its own
 * Slack app installed, and no `publish_notice` row (sent, waiting, or failed
 * for good) under its key, and no channel introduction carrying it.
 */
export function createPostgresPublishNoticeStore(
  db: Database,
): PublishNoticeStore {
  return {
    enqueueAtomic: (entry) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`
          SELECT id FROM agents WHERE id = ${entry.agentId}::uuid
          FOR KEY SHARE`);
        await lockNoticeApp(tx, entry.agentId);
        const [owed] = rowsOf<{ unsent: boolean; uncarried: boolean }>(
          await tx.execute(sql`
            SELECT ${noticeUnsent} AS unsent, ${noticeUncarried} AS uncarried
            FROM agents a
            JOIN slack_apps sa ON sa.id = ${entry.appId}::uuid
            WHERE a.id = ${entry.agentId}::uuid`),
        );
        if (owed === undefined || !owed.unsent) return "duplicate";
        if (!owed.uncarried) return "carried";
        const put = await createPostgresSlackOutboxStore(tx).enqueue(entry);
        return put === "enqueued" ? put : "duplicate";
      }),

    async due(limit, after) {
      const rows = rowsOf<{
        workspace_id: string;
        agent_id: string;
        agent_name: string;
        agent_summary: string | null;
        emoji: boolean;
        publisher_name: string | null;
        team_id: string;
        team_name: string;
        channel_id: string;
        app_id: string;
        installation_id: string;
        slack_team_id: string;
        locale: UserLocale | null;
      }>(
        await db.execute(sql`
          SELECT a.workspace_id, a.id AS agent_id, a.name AS agent_name,
                 a.description AS agent_summary, pu.display_name AS publisher_name,
                 t.id AS team_id, t.name AS team_name,
                 t.managing_slack_channel_id AS channel_id,
                 sa.id AS app_id, i.id AS installation_id, i.team_id AS slack_team_id,
                 ${hearsEmoji(sql`sa`)} AS emoji,
                 ${noticeLocale(sql`a.active_release_id`, sql`pu.locale`)} AS locale
          FROM agents a
          JOIN member_teams t ON t.id = a.managing_team_id
          JOIN agent_releases r ON r.id = a.active_release_id
          LEFT JOIN users pu ON pu.id = r.created_by
          ${agentSlackInstall}
          WHERE a.status = 'active' AND a.deleted_at IS NULL
            AND t.archived_at IS NULL
            AND t.managing_slack_channel_id IS NOT NULL
            AND ${noticeUnsent} AND ${noticeUncarried}
            AND (${after}::uuid IS NULL OR a.id > ${after}::uuid)
          ORDER BY a.id
          LIMIT ${limit}`),
      );
      return rows.map((row) => ({
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        agentName: row.agent_name,
        agentSummary: row.agent_summary,
        emoji: row.emoji,
        publisherName: row.publisher_name,
        teamId: row.team_id,
        teamName: row.team_name,
        channelId: row.channel_id,
        appId: row.app_id,
        installationId: row.installation_id,
        slackTeamId: row.slack_team_id,
        locale: row.locale ?? DEFAULT_USER_LOCALE,
      }));
    },

    async hold(appId, channelId, hold) {
      await db
        .update(slackApps)
        .set(
          hold === null
            ? { noticeHold: null, noticeHoldChannelId: null }
            : { noticeHold: hold, noticeHoldChannelId: channelId },
        )
        .where(eq(slackApps.id, appId));
    },
  };
}
