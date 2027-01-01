import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  type SlackNoticeName,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import type { Notice, NoticeFacts } from "@werft-ai/contracts/notices";
import {
  type SurfaceBindingRecord,
  type SurfaceGuestPauseChannel,
  type SurfaceGuestPauseStore,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { hasAgentRelation } from "../access-control/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  agents,
  linkedAccounts,
  memberships,
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
  users,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { keepForManagers } from "./agent-admin-dms.ts";
import { agentAccountOn } from "./channel-agent-account.ts";
import { publishedNoticeLocale } from "./notice-locale.ts";
import { personNoticeBody } from "./person-notices.ts";
import { liveSlackInstallOf } from "./slack-channel-members.ts";
import {
  bindingColumns,
  channelOf,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

type PausedChannel = SurfaceGuestPauseChannel &
  Pick<SurfaceBindingRecord, "id" | "workspaceId" | "agentId"> & {
    pausedAt: Date;
  };

export function createPostgresSurfaceGuestPauseStore(
  db: Database,
): SurfaceGuestPauseStore {
  return {
    installOf: (workspaceId, agentId) =>
      liveSlackInstallOf(db, workspaceId, agentId),
    async agentAccountOf(channel) {
      const [row] = await db
        .select({
          on: agentAccountOn(),
          guestPausedAt: surfaceBindings.agentAccountGuestPausedAt,
        })
        .from(surfaceBindings)
        .where(channelOf(channel.installationId, channel.channelId))
        .limit(1);
      return row ?? null;
    },
    pause: (channel) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .update(surfaceBindings)
          .set({
            agentAccountGuestPausedAt: DB_NOW,
            revision: sql`${surfaceBindings.revision} + 1`,
            updatedAt: DB_NOW,
          })
          .where(
            and(
              channelOf(channel.installationId, channel.channelId),
              agentAccountOn(),
              isNull(surfaceBindings.agentAccountGuestPausedAt),
            ),
          )
          .returning(bindingColumns);
        if (!row?.agentAccountGuestPausedAt) return "not_on";
        const pausedAt = row.agentAccountGuestPausedAt;
        await writeReceipt(tx, null, recordOf(row), "set_surface_binding", {
          agent_account_guest_paused_at: pausedAt.toISOString(),
        });
        const paused = { ...row, ...channel, pausedAt };
        await enqueueChannelLine(tx, paused);
        await enqueueAdminDms(tx, paused, "paused");
        await wakeSlack(tx, "outbox");
        return "paused";
      }),
    guestsLeft: (channel) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .select({
            id: surfaceBindings.id,
            workspaceId: surfaceBindings.workspaceId,
            agentId: surfaceBindings.agentId,
            pausedAt: surfaceBindings.agentAccountGuestPausedAt,
          })
          .from(surfaceBindings)
          .where(
            and(
              channelOf(channel.installationId, channel.channelId),
              isNotNull(surfaceBindings.agentAccountGuestPausedAt),
            ),
          )
          .limit(1);
        if (!row?.pausedAt) return "not_paused";
        await enqueueAdminDms(
          tx,
          { ...row, ...channel, pausedAt: row.pausedAt },
          "left",
        );
        await wakeSlack(tx, "outbox");
        return "told";
      }),
  };
}

/** The channel's line, at its top. */
async function enqueueChannelLine(
  tx: Database,
  binding: PausedChannel,
): Promise<void> {
  const [to] = await tx
    .select({
      slackAppId: slackApps.id,
      locale: publishedNoticeLocale(sql`${agents.activeReleaseId}`),
    })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .innerJoin(agents, eq(agents.id, binding.agentId))
    .where(eq(slackInstallations.id, binding.installationId))
    .limit(1);
  if (!to) return;
  const locale = to.locale ?? DEFAULT_USER_LOCALE;
  await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: binding.workspaceId,
      agentId: binding.agentId,
      slackAppId: to.slackAppId,
      installationId: binding.installationId,
      ...surfaceOutboxSaid({
        kind: "channel_scope_notice",
        body: {
          ...slackNoticeSaid(locale, { message: "agentAccountGuestPaused" }),
          locale,
        },
      }),
      channelId: binding.channelId,
      threadTs: "",
      slackUserId: null,
      sessionId: null,
      sessionLinkId: null,
      dedupeKey: `agent-account-paused:${binding.agentId}:${binding.id}:${binding.pausedAt.toISOString()}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey });
}

/**
 * The notice to each manager of the agent, once per person, pause and `what`:
 * in the console, and in a direct message from the channel's app where their
 * Slack account in the channel's workspace is linked. The workspace's managers
 * are not told.
 */
const enqueueAdminDms = (
  tx: Database,
  binding: PausedChannel,
  what: "paused" | "left",
) =>
  enqueueChannelAdminDms(tx, binding, {
    tells:
      what === "paused"
        ? "agentAccountGuestPausedAdmin"
        : "agentAccountGuestsLeftAdmin",
    state: what === "paused" ? "guests" : "left",
    key: `agent-account-${what}`,
    at: binding.pausedAt,
    // The channel's settings say it is paused, not that it need not be.
    ...(what === "left" && { under_stop: "goes" }),
  });

/** The same for anything that befell the channel `at` a time, by `key`. */
export async function enqueueChannelAdminDms(
  tx: Database,
  binding: Pick<PausedChannel, "id" | "workspaceId" | "agentId"> & {
    installationId: string;
  },
  told: {
    tells: SlackNoticeName;
    state: NoticeFacts<"channel_outsiders">["state"];
    key: string;
    at: Date;
    under_stop?: "goes";
  },
): Promise<void> {
  const notice = {
    kind: "channel_outsiders",
    facts: { agent: { agent: binding.agentId }, state: told.state },
  } satisfies Notice;
  const at = `${binding.id}:${told.at.toISOString()}`;
  await keepForManagers(
    tx,
    { id: binding.agentId, workspaceId: binding.workspaceId },
    `${told.key}:${binding.agentId}:${at}`,
    notice,
  );
  const admins = await tx
    .select({
      userId: memberships.userId,
      locale: users.locale,
      slackAppId: slackApps.id,
      slackUserId: linkedAccounts.externalUserId,
    })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, binding.workspaceId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.status, "active"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
      ),
    )
    .innerJoin(
      memberships,
      and(
        eq(memberships.workspaceId, linkedAccounts.workspaceId),
        eq(memberships.userId, linkedAccounts.userId),
        isNull(memberships.disabledAt),
      ),
    )
    .innerJoin(
      users,
      and(eq(users.id, memberships.userId), isNull(users.disabledAt)),
    )
    .where(
      and(
        eq(slackInstallations.id, binding.installationId),
        hasAgentRelation(
          tx,
          binding.workspaceId,
          memberships.userId,
          binding.agentId,
          "manager",
        ),
      ),
    );
  for (const admin of admins) {
    const locale = (admin.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
    await tx
      .insert(slackOutbox)
      .values({
        id: randomUUID(),
        workspaceId: binding.workspaceId,
        agentId: binding.agentId,
        slackAppId: admin.slackAppId,
        installationId: binding.installationId,
        ...surfaceOutboxSaid({
          kind: "agent_admin_dm",
          body: {
            tells: told.tells,
            ...(await personNoticeBody(
              tx,
              {
                workspaceId: binding.workspaceId,
                userId: admin.userId,
                locale,
              },
              notice,
            )),
            locale,
            ...(told.under_stop && { under_stop: told.under_stop }),
            channels_agent_id: binding.agentId,
          },
        }),
        channelId: admin.slackUserId,
        threadTs: "",
        slackUserId: null,
        sessionId: null,
        sessionLinkId: null,
        // `agentAdminDmHolds` reads the person from the key's third part.
        dedupeKey: `${told.key}:${binding.agentId}:${admin.userId}:${at}`,
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  }
}
