import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  slackEscaped,
  type UserLocale,
} from "@werft-ai/contracts";
import { surfaceOutboxSaid } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { MemoryChannels, SlackChannelAt } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { slackOutbox } from "./schema.ts";
import { agentChannelAudience } from "./session-slack-place.ts";
import { callsTurnedOff } from "./shared-channel-sql.ts";

/** Sets the receipts of a line that was queued and then not sent right. */
export async function countUntold(
  tx: Database,
  receiptIds: readonly string[],
  postingOff: boolean,
): Promise<void> {
  await tx.execute(sql`
    UPDATE receipts SET result = result || jsonb_build_object(
      'told_channels', (result ->> 'told_channels')::int - 1,
      'posting_off_channels',
        (result ->> 'posting_off_channels')::int + ${postingOff ? 1 : 0}::int)
    WHERE id = ANY(${`{${receiptIds.join(",")}}`}::uuid[])
      AND result ? 'told_channels'`);
}

/** By what the agent is in the channel now. */
async function placeIn(db: Database, agentId: string, at: SlackChannelAt) {
  const [place] = rowsOf<{
    workspace_id: string;
    installation_id: string;
    slack_app_id: string;
    posting_off: boolean;
  }>(
    await db.execute(sql`
      SELECT b.workspace_id, b.installation_id, sa.id AS slack_app_id,
        ${callsTurnedOff(sql`b.installation_id`, sql`b.external_surface_id`)} AS posting_off
      FROM surface_bindings b
      JOIN slack_installations i ON i.id = b.installation_id
        AND i.team_id = ${at.slackTeamId}
      JOIN slack_apps sa ON sa.app_id = i.app_id
      WHERE b.agent_id = ${agentId}::uuid AND b.surface = 'slack'
        AND b.external_surface_id = ${at.channelId}
        AND b.status = 'ready' AND b.revoked_at IS NULL
      LIMIT 1`),
  );
  return place ?? null;
}

/** What an agent's memory asks of its Slack channels, and tells them. */
export const memoryChannels: MemoryChannels = {
  audience: agentChannelAudience,

  async placeOf(db, agentId, at) {
    const place = await placeIn(db, agentId, at);
    return place === null
      ? null
      : {
          installationId: place.installation_id,
          postingOff: place.posting_off,
        };
  },

  async mover(db, { agentId, userId }) {
    // An email kept as a display name is no name to tell a channel.
    const [row] = rowsOf<{ name: string | null; locale: UserLocale | null }>(
      await db.execute(sql`
        SELECT CASE WHEN lower(trim(u.display_name)) NOT IN ('', lower(u.email))
            THEN u.display_name END AS name,
          ${noticeLocale(sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ${agentId}::uuid)`, sql`u.locale`)} AS locale
        FROM users u WHERE u.id = ${userId}::uuid`),
    );
    return {
      name: row?.name ?? null,
      locale: row?.locale ?? DEFAULT_USER_LOCALE,
    };
  },

  async tell(tx, notice) {
    const { agentId, slackTeamId, channelId, locale, words } = notice;
    const at = await placeIn(tx, agentId, notice);
    if (at === null) return;
    await tx.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: at.workspace_id,
      agentId,
      slackAppId: at.slack_app_id,
      installationId: at.installation_id,
      ...surfaceOutboxSaid({
        kind: "channel_scope_notice",
        body: {
          tells: "memory.moved",
          text: words.plain,
          ...(words.members === null
            ? {}
            : { for_members: slackEscaped(words.members) }),
          locale,
          receipt_ids: notice.receiptIds,
        },
      }),
      channelId,
      threadTs: "",
      slackUserId: null,
      sessionId: null,
      sessionLinkId: null,
      dedupeKey: `memory-moved:${notice.id}:${slackTeamId}:${channelId}`,
    });
    await wakeSlack(tx, "outbox");
  },
};
