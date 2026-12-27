import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  ENDED_ADMISSION_STATES,
  slackNoticeText,
} from "@werft-ai/contracts";
import { and, eq, isNull, notInArray, or, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
} from "../schema.ts";
import { expression, firstTurnActor } from "../sessions/index.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { enqueueChannelAdminDms } from "./surface-guest-pause.ts";

/**
 * Tells whoever asked for each open task of a channel that the channel is
 * shared with another organization now and that their task goes on in Werft
 * alone: to them alone, in the task's thread, once a thread. A task no linked
 * Slack account asked for tells no one. In the transaction that records the
 * share, before the threads are detached.
 */
export async function enqueueSharedChannelNotices(
  tx: Database,
  channel: { agentId: string; channelId: string },
): Promise<void> {
  const session = expression(sql`"session_links"."session_id"`);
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
      locale: sessionNoticeLocale(session, sql`${sessionLinks.createdBy}`),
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
          sql`coalesce(${firstTurnActor(session)}, ${sessionLinks.createdBy})`,
        ),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .innerJoin(
      surfaceBindings,
      and(
        eq(surfaceBindings.id, sessionLinks.surfaceBindingId),
        // A task of an earlier connection of the channel, last heard shared
        // there, is not newly in a shared one.
        or(
          isNull(surfaceBindings.revokedAt),
          eq(surfaceBindings.externalShared, false),
        ),
      ),
    )
    .where(
      and(
        eq(sessionLinks.agentId, channel.agentId),
        eq(sessionLinks.channelId, channel.channelId),
        isNull(sessionLinks.closedAt),
        notInArray(sessions.admissionState, [...ENDED_ADMISSION_STATES]),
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
}

/**
 * Tells the agent's admins what a share stopped in the channel: its routines,
 * and the connected tools and files they had turned on there.
 */
export async function enqueueSharedChannelAdminNotices(
  tx: Database,
  binding: {
    id: string;
    workspaceId: string;
    agentId: string;
    installationId: string | null;
    at: Date;
  },
): Promise<void> {
  if (binding.installationId === null) return;
  await enqueueChannelAdminDms(
    tx,
    { ...binding, installationId: binding.installationId },
    {
      message: "channelSharedAdmin",
      key: "channel-shared",
      at: binding.at,
    },
  );
}
