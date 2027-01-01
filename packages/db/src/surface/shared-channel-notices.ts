import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  ENDED_ADMISSION_STATES,
  slackNoticeSaid,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { surfaceOutboxSaid } from "@werft-ai/platform";
import { and, eq, isNull, notInArray, or, type SQL, sql } from "drizzle-orm";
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
import { expression, firstTurnActor, joinSession } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { enqueueChannelAdminDms } from "./surface-guest-pause.ts";

const sharedNoticeKey = (linkId: SQL) =>
  sql`('notice:channel_shared:' || (${linkId})::text)`;

/**
 * The agent posts in the channel, no emergency stop over it: whoever a stop
 * kept from being told that the channel is shared is told with that post, if
 * it still is and their task is open, though the share detached its thread. In
 * the transaction the post's send begins in; nothing else brings a post a stop
 * held back again.
 */
export async function tellHeldSharedChannelNotices(
  tx: Database,
  post: { workspaceId: string; agentId: string; channelId: string },
): Promise<void> {
  const told = rowsOf(
    await tx.execute(sql`
      UPDATE slack_outbox SET status = 'pending', error_code = NULL,
        next_attempt_at = NULL
      WHERE id IN (
        SELECT o.id FROM session_links l ${joinSession("s", "l.session_id")}
        JOIN surface_bindings b
          ON b.id = l.surface_binding_id AND b.external_shared
        JOIN slack_outbox o ON o.dedupe_key = ${sharedNoticeKey(sql`l.id`)}
        WHERE l.workspace_id = ${post.workspaceId}::uuid
          AND l.agent_id = ${post.agentId}::uuid
          AND l.channel_id = ${post.channelId}
          AND s.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})
          AND o.status = 'failed'
          AND o.error_code = ${TURN_EMERGENCY_STOPPED_REASON}
        FOR UPDATE OF o SKIP LOCKED)
      RETURNING id`),
  );
  if (told.length > 0) await wakeSlack(tx, "outbox");
}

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
          ...surfaceOutboxSaid({
            kind: "notice",
            body: {
              ...slackNoticeSaid(locale, { message: "taskChannelShared" }),
              locale,
            },
          }),
          sessionId: null,
          sessionLinkId: null,
          dedupeKey: sharedNoticeKey(sql`${linkId}::uuid`),
        };
      }),
    )
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
}

/**
 * Tells the agent's managers what a share stopped in the channel: its routines,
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
      tells: "channelSharedAdmin",
      state: "shared",
      key: "channel-shared",
      at: binding.at,
    },
  );
}
