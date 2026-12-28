import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type McpRefusal,
  slackMcpRefusalSaid,
  slackNoticeShown,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type McpRefusedResult,
  mcpRefusalTold,
  mcpRefusedForAccount,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { takesOwnAccount } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox, workspaceMcpServers } from "../schema.ts";
import { turnAskedByOutsider } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { noteAccountNeed } from "./account-needs.ts";
import { originThreadAskedIn, takesFrom } from "./code-channel-links.ts";
import { linkDetached } from "./detached-threads.ts";

type RefusedCall = {
  sessionId: string;
  turn: number;
  result: McpRefusedResult;
};

/**
 * Where the person who asked the turn in Slack reads what is for them alone:
 * the thread they are answered in, the session's own, the one its work left for
 * a code channel, or the one it is attached to.
 * None for a turn nobody asked with a post of theirs, and a guest's.
 */
async function askerPlace(db: Database, of: RefusedCall) {
  const [place] = rowsOf<{
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
    linkId: string | null;
    slackUserId: string;
    locale: UserLocale | null;
  }>(
    await db.execute(sql`
      SELECT at.workspace_id AS "workspaceId", at.agent_id AS "agentId",
        sa.id AS "slackAppId", at.installation_id AS "installationId",
        at.channel_id AS "channelId", at.thread_ts AS "threadTs",
        at.link_id AS "linkId", la.external_user_id AS "slackUserId", u.locale
      FROM turns
      JOIN sessions ON sessions.id = turns.session_id
      CROSS JOIN LATERAL (
        SELECT l.id AS link_id, l.workspace_id, l.agent_id, l.installation_id,
          l.channel_id, l.thread_id AS thread_ts
        FROM session_links l
        WHERE l.session_id = turns.session_id AND l.role = 'primary'
          AND l.closed_at IS NULL AND NOT ${linkDetached()}
        UNION ALL
        SELECT NULL, p.workspace_id, p.agent_id, p.installation_id,
          p.channel_id, p.thread_ts
        FROM thread_personal_sessions p
        WHERE p.session_id = turns.session_id
      ) at
      JOIN slack_installations i ON i.id = at.installation_id
        AND i.team_id = turns.slack_message->>'team_id'
        AND i.status <> 'revoked'
      JOIN slack_apps sa ON sa.app_id = i.app_id
      JOIN linked_accounts la ON la.workspace_id = at.workspace_id
        AND la.user_id::text = turns.requester_id
        AND la.provider = 'slack'
        AND la.external_tenant = i.team_id
        AND la.status = 'active'
      JOIN users u ON u.id = la.user_id
      WHERE turns.session_id = ${of.sessionId}::uuid
        AND turns.sequence = ${of.turn}
        AND ${takesFrom(sql`at.link_id`, sql`at.channel_id`, sql`turns.slack_message->>'channel_id'`)}
        AND turns.requester_kind = 'user'
        AND NOT coalesce(${turnAskedByOutsider}, false)
        AND NOT sessions.preview
      LIMIT 1`),
  );
  if (place === undefined || place.linkId === null) return place ?? null;
  const origin = await originThreadAskedIn(db, place.linkId, {
    sessionId: of.sessionId,
    sequence: of.turn,
  });
  return { ...place, ...origin };
}

/**
 * Tells the person who asked for the turn, and nobody else, of a tool call an
 * MCP server did not take: once per server and reason in the turn. Returns
 * what they are told, for the call's receipt, which they read it from on the
 * web. In a channel's thread one their own account might do is asked about
 * by its card instead.
 */
export function tellMcpRefusal(
  db: Database,
  refused: RefusedCall,
): Promise<McpRefusal | null> {
  const { sessionId, turn, result } = refused;
  return db.transaction(async (tx) => {
    const serverId =
      "workspace_server_id" in result ? result.workspace_server_id : null;
    const [server] =
      serverId === null
        ? []
        : await tx
            .select()
            .from(workspaceMcpServers)
            .where(eq(workspaceMcpServers.id, serverId));
    const told = mcpRefusalTold(
      result,
      server !== undefined && takesOwnAccount(server),
    );
    if (told === null) return null;
    if (
      serverId !== null &&
      mcpRefusedForAccount(result) &&
      (await noteAccountNeed(tx, { sessionId, turn, serverId }))
    ) {
      return null;
    }
    const to = await askerPlace(tx, refused);
    if (to === null) return told;
    const locale = to.locale ?? DEFAULT_USER_LOCALE;
    // A direct message has no one else to keep it from.
    const direct = to.channelId.startsWith("D");
    const said = slackMcpRefusalSaid(locale, told);
    // What is not for the asker alone goes under the turn's answer.
    if (
      !direct &&
      to.linkId !== null &&
      slackNoticeShown(said.tells).to === "everyone"
    ) {
      return told;
    }
    const [row] = await tx
      .insert(slackOutbox)
      .values({
        id: randomUUID(),
        workspaceId: to.workspaceId,
        agentId: to.agentId,
        slackAppId: to.slackAppId,
        installationId: to.installationId,
        ...surfaceOutboxSaid({
          kind: direct ? "failure_notice" : "notice",
          body: { ...said, locale },
        }),
        channelId: to.channelId,
        threadTs: to.threadTs,
        slackUserId: direct ? null : to.slackUserId,
        sessionId,
        sessionLinkId: to.linkId,
        dedupeKey: `mcp_refused:${sessionId}:${turn}:${told.server}:${told.reason}`,
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey })
      .returning({ id: slackOutbox.id });
    if (row) await wakeSlack(tx, "outbox");
    return told;
  });
}
