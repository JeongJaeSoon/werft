import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type McpRefusal,
  type SessionId,
  slackMcpRefusalSaid,
  slackNoticeShown,
  type UserLocale,
} from "@werft-ai/contracts";
import { type SurfaceOutboxEntry, surfaceDmRow } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { insertConnectionWait } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import {
  askedPost,
  holdSessionKey,
  turnAskedByOutsider,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { accountsOfWork } from "./account-use.ts";
import { originThreadAskedIn, takesFrom } from "./code-channel-links.ts";
import { connectableBy, saidToConnect } from "./connection-wait-offers.ts";
import {
  type McpAccountOwner,
  workHeardOutside,
} from "./connection-wait-rule.ts";
import { linkDetached } from "./detached-threads.ts";
import { rowOf } from "./slack-outbox-entry.ts";

type OfTurn = { sessionId: string; turn: number };

/**
 * Where the person who asked the turn in Slack reads what is for them alone:
 * the thread they are answered in, the session's own, the one its work left for
 * a code channel, or the one it is attached to.
 * None for a turn nobody asked with a post of theirs, and a guest's.
 */
export async function askerPlace(db: Database, of: OfTurn) {
  const [place] = rowsOf<{
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    installationId: string;
    channelId: string;
    threadTs: string;
    linkId: string | null;
    /** The turn that began the work this one is of. */
    asked: number;
    userId: string;
    slackUserId: string;
    locale: UserLocale | null;
  }>(
    await db.execute(sql`
      SELECT at.workspace_id AS "workspaceId", at.agent_id AS "agentId",
        sa.id AS "slackAppId", at.installation_id AS "installationId",
        at.channel_id AS "channelId", at.thread_ts AS "threadTs",
        at.link_id AS "linkId",
        coalesce(turns.asked_sequence, turns.sequence) AS asked,
        la.user_id AS "userId",
        la.external_user_id AS "slackUserId", u.locale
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
        AND i.team_id = ${askedPost(sql`turns`)}->>'team_id'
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
        AND ${takesFrom(sql`at.link_id`, sql`at.channel_id`, sql`${askedPost(sql`turns`)}->>'channel_id'`)}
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

/** Whether a connection would mend it, and whose had ended; null for none. */
function mendedBy(
  told: McpRefusal,
): { ended: McpAccountOwner | null } | undefined {
  switch (told.reason) {
    case "reconnect":
      return { ended: told.account };
    case "not_connected":
    case "no_account":
      return { ended: null };
    default:
      return undefined;
  }
}

/**
 * Whether the work in the thread goes on with their own account of the server
 * as they allowed: how it ended says that the account was disconnected.
 */
async function allowedThere(
  db: Database,
  to: { channelId: string; threadTs: string; userId: string },
  serverId: string,
): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM mcp_account_asks a
      WHERE a.slack_channel_id = ${to.channelId}
        AND a.slack_thread_ts = ${to.threadTs}
        AND a.requester_user_id = ${to.userId}::uuid
        AND a.server_id = ${serverId}::uuid
        AND a.carried_out_at IS NOT NULL AND a.chosen <> 'decline'
      LIMIT 1`),
  );
  return rows.length === 1;
}

/**
 * Tells the person who asked for the turn what `told` says, once. Work that an
 * account would mend, and would use where it is, waits for one, and goes on by
 * itself once it is there: who can connect it is told so, with the way there.
 * Not for an account of their own in a channel, where using it is theirs to
 * choose each time. Work with someone from outside heard in it is told of all
 * the same, with nothing promised. Nobody else is written to.
 * True when it waits, and would go on.
 */
export async function tellAsker(
  tx: Database,
  of: OfTurn & {
    told: McpRefusal;
    /** The workspace's server; null for one no connection mends. */
    serverId: string | null;
  },
): Promise<boolean> {
  const { sessionId, turn, told, serverId } = of;
  const to = await askerPlace(tx, of);
  if (to === null) return false;
  const locale = to.locale ?? DEFAULT_USER_LOCALE;
  // A direct message has no one else to keep it from.
  const direct = to.channelId.startsWith("D");
  const mended = mendedBy(told);
  if (
    to.linkId === null &&
    mended?.ended === "own" &&
    serverId !== null &&
    (await allowedThere(tx, to, serverId))
  ) {
    return false;
  }
  const own = mended?.ended === "own" || told.reason === "not_connected";
  let waitId: string | null = null;
  let accounts: McpAccountOwner[] = [];
  let outside = false;
  let says = told;
  if (
    serverId !== null &&
    to.linkId !== null &&
    mended !== undefined &&
    (direct || !own)
  ) {
    const { ended } = mended;
    const used = await accountsOfWork(tx, { sessionId, asked: to.asked });
    accounts = (used.get(serverId) ?? []).filter(
      (account) => ended === null || account === ended,
    );
    // Nobody is told to connect one of theirs that would not be used there.
    if (told.reason === "not_connected" && !accounts.includes("own")) {
      says = { server: told.server, reason: "no_account" };
    }
    if (accounts.length > 0) {
      // The session, then the wait: as a stop takes them.
      await holdSessionKey(tx, sessionId as SessionId);
      outside = await workHeardOutside(tx, { sessionId, asked: to.asked });
      waitId = await insertConnectionWait(tx, {
        serverId,
        sessionId,
        asked: to.asked,
        requesterUserId: to.userId,
        account: ended,
        outside,
      });
    }
  }
  const goesOn = waitId !== null && !outside;
  const said = slackMcpRefusalSaid(locale, says);
  // What is not for the asker alone goes under the turn's answer.
  if (
    !direct &&
    to.linkId !== null &&
    slackNoticeShown(said.tells).to === "everyone"
  ) {
    return goesOn;
  }
  const body = saidToConnect(
    { ...said, locale },
    { server: told.server, again: mended?.ended != null },
    outside ? undefined : await connectableBy(tx, to, accounts),
    locale,
  );
  const row = {
    workspaceId: to.workspaceId,
    agentId: to.agentId,
    appId: to.slackAppId,
    installationId: to.installationId,
    channelId: to.channelId,
    threadTs: to.threadTs,
    sessionId,
    sessionLinkId: to.linkId,
    // How it stands is read by the wait it ends in (standing-rows.ts). Work
    // that waits is told of once, in whichever of its turns it was refused.
    dedupeKey:
      waitId === null
        ? `mcp_refused:${sessionId}:${turn}:${told.server}:${told.reason}`
        : `mcp_refused:${sessionId}:${to.asked}:${told.server}:wait:${waitId}`,
  };
  const alone = {
    ...row,
    kind: "notice",
    surfaceUserId: to.slackUserId,
    body,
  } as const;
  const rows: SurfaceOutboxEntry[] = direct
    ? [{ ...row, kind: "failure_notice", surfaceUserId: null, body }]
    : slackNoticeShown(said.tells).kind === "turn"
      ? [alone, surfaceDmRow(alone, true)]
      : [alone];
  const written = await tx
    .insert(slackOutbox)
    .values(rows.map((each) => ({ ...rowOf(each), id: randomUUID() })))
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (written.length > 0) await wakeSlack(tx, "outbox");
  return goesOn;
}
