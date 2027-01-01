import type { ChannelOwners, PlaceMembers } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

export type ChannelOwnersOf = (channel: {
  workspaceId: string;
  teamId: string;
  channelId: string;
}) => Promise<ChannelOwners>;

/**
 * Whether an active owner of the workspace is in a private Slack channel now,
 * by the Slack account they linked, as an agent's app that is in it finds. No
 * owner is in a channel Slack deleted.
 */
export const createChannelOwners =
  (
    db: Database,
    members: Pick<PlaceMembers, "slackMembership">,
  ): ChannelOwnersOf =>
  async ({ workspaceId, teamId, channelId }) => {
    const apps = rowsOf<{
      agent_id: string;
      installation_id: string;
      bot_user_id: string;
      gone: boolean;
    }>(
      await db.execute(sql`
        SELECT b.agent_id::text AS agent_id, i.id::text AS installation_id,
          i.bot_user_id, b.status = 'gone' AS gone
        FROM slack_installations i
        JOIN surface_bindings b ON b.installation_id = i.id
        WHERE i.workspace_id = ${workspaceId}::uuid AND i.team_id = ${teamId}
          AND b.external_surface_id = ${channelId}
          AND b.surface_kind = 'private_channel'
          AND (b.status = 'gone'
            OR (i.status = 'verified' AND b.status NOT IN ('left', 'revoked')))
        ORDER BY gone, b.id`),
    );
    if (apps.length > 0 && apps.every((app) => app.gone)) return "none";
    const owners = rowsOf<{ id: string }>(
      await db.execute(sql`
        SELECT DISTINCT la.external_user_id AS id FROM memberships m
        JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
        JOIN linked_accounts la ON la.workspace_id = m.workspace_id
          AND la.user_id = m.user_id AND la.provider = 'slack'
          AND la.status = 'active' AND la.external_tenant = ${teamId}
        WHERE m.workspace_id = ${workspaceId}::uuid AND m.role = 'owner'
          AND m.disabled_at IS NULL`),
    ).map((row) => row.id);
    for (const app of apps) {
      if (app.gone) continue;
      const asked = (slackUserId: string) =>
        members.slackMembership({
          workspaceId,
          agentId: app.agent_id,
          installationId: app.installation_id,
          channelId,
          slackUserId,
        });
      // An app taken out of the channel may still hold its last list.
      if ((await asked(app.bot_user_id)) !== "member") continue;
      const found = await Promise.all(owners.map(asked));
      if (found.includes("member")) return "some";
      if (!found.includes("unconfirmed")) return "none";
    }
    return "unknown";
  };
