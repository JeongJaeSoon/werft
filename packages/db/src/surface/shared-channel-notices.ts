import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  ENDED_SESSION_STATUSES,
  slackNoticeText,
} from "@werft-ai/contracts";
import { and, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import { expression, firstTurnActor } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * Tells whoever asked for each open task of a channel that the channel is
 * shared with another organization now and that their task goes on knowing
 * what it read before: to them alone, in the task's thread, once a thread. A
 * task no linked Slack account asked for tells no one. In the transaction
 * that records the share.
 */
export async function enqueueSharedChannelNotices(
  tx: Database,
  channel: { agentId: string; channelId: string },
): Promise<void> {
  const tasks = await tx
    .select({
      linkId: sessionLinks.id,
      workspaceId: sessionLinks.workspaceId,
      agentId: sessionLinks.agentId,
      slackAppId: slackApps.id,
      installationId: sessionLinks.installationId,
      channelId: sessionLinks.channelId,
      threadTs: sessionLinks.threadId,
      slackUserId: linkedAccounts.externalUserId,
      locale: users.locale,
    })
    .from(sessionLinks)
    .innerJoin(sessions, eq(sessions.id, sessionLinks.sessionId))
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, sessionLinks.installationId),
    )
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, sessionLinks.workspaceId),
        eq(
          linkedAccounts.userId,
          sql`coalesce(${firstTurnActor(expression(sql`"session_links"."session_id"`))}, ${sessionLinks.createdBy})`,
        ),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .innerJoin(users, eq(users.id, linkedAccounts.userId))
    .where(
      and(
        eq(sessionLinks.agentId, channel.agentId),
        eq(sessionLinks.channelId, channel.channelId),
        isNull(sessionLinks.closedAt),
        notInArray(sessions.status, [...ENDED_SESSION_STATUSES]),
      ),
    );
  if (tasks.length === 0) return;
  await tx
    .insert(slackOutbox)
    .values(
      tasks.map(({ linkId, locale: chosen, ...place }) => {
        const locale = chosen ?? DEFAULT_USER_LOCALE;
        return {
          ...place,
          id: randomUUID(),
          kind: "notice" as const,
          sessionId: null,
          sessionLinkId: null,
          body: {
            text: slackNoticeText(locale, { message: "taskChannelShared" }),
            locale,
          },
          dedupeKey: `notice:channel_shared:${linkId}`,
        };
      }),
    )
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  await wakeSlack(tx, "outbox");
}
