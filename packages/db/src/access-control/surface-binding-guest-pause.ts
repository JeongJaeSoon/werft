import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type SurfaceBindingRecord,
  type SurfaceGuestPauseChannel,
  type SurfaceGuestPauseStore,
} from "@werft-ai/platform";
import { and, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
  users,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "../surface/index.ts";
import { approverCandidatePages } from "./session-shares.ts";
import {
  bindingColumns,
  channelOf,
  recordOf,
  writeReceipt,
} from "./surface-binding-record.ts";

type AdminNotice =
  | "agentAccountGuestPausedAdmin"
  | "agentAccountGuestsLeftAdmin";

type PausedChannel = SurfaceGuestPauseChannel &
  Pick<SurfaceBindingRecord, "workspaceId" | "agentId">;

export function createPostgresSurfaceGuestPauseStore(
  db: Database,
): SurfaceGuestPauseStore {
  return {
    async agentAccountOf(channel) {
      const [row] = await db
        .select({
          on: surfaceBindings.agentAccount,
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
            agentAccountGuestPausedAt: sql`clock_timestamp()`,
            revision: sql`${surfaceBindings.revision} + 1`,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              channelOf(channel.installationId, channel.channelId),
              eq(surfaceBindings.agentAccount, true),
              isNull(surfaceBindings.agentAccountGuestPausedAt),
            ),
          )
          .returning(bindingColumns);
        if (!row?.agentAccountGuestPausedAt) return "not_on";
        const pausedAt = row.agentAccountGuestPausedAt.toISOString();
        await writeReceipt(tx, null, recordOf(row), "set_surface_binding", {
          agent_account_guest_paused_at: pausedAt,
        });
        const paused = { ...row, ...channel };
        const key = `agent-account-guest:${row.id}:${pausedAt}`;
        await enqueueChannelLine(tx, paused, `${key}:channel`);
        await enqueueAdminDms(
          tx,
          paused,
          `${key}:paused`,
          "agentAccountGuestPausedAdmin",
        );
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
          { ...row, ...channel },
          `agent-account-guest:${row.id}:${row.pausedAt.toISOString()}:left`,
          "agentAccountGuestsLeftAdmin",
        );
        await wakeSlack(tx, "outbox");
        return "told";
      }),
  };
}

/** The channel's line, at its top, in the language of the agent's release. */
async function enqueueChannelLine(
  tx: Database,
  binding: PausedChannel,
  dedupeKey: string,
): Promise<void> {
  const [said] = rowsOf<{ locale: UserLocale | null }>(
    await tx.execute(sql`
      SELECT ${noticeLocale(
        sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ${binding.agentId}::uuid)`,
        sql`NULL`,
      )} AS locale`),
  );
  const locale = said?.locale ?? DEFAULT_USER_LOCALE;
  const body = asWerftNotice({
    text: SLACK_NOTICE_MESSAGES[locale].agentAccountGuestPaused,
    locale,
  });
  await tx.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key)
    SELECT ${randomUUID()}::uuid, ${binding.workspaceId}::uuid,
      ${binding.agentId}::uuid, a.id, i.id, 'agent_account_notice',
      ${binding.channelId}, '', ${JSON.stringify(body)}::jsonb, ${dedupeKey}
    FROM slack_installations i
    JOIN slack_apps a ON a.app_id = i.app_id
    WHERE i.id = ${binding.installationId}::uuid
    ON CONFLICT (dedupe_key) DO NOTHING`);
}

/**
 * A direct message from the channel's app to each person who can turn the
 * account on again (the workspace's managers and the agent's admins) whose
 * Slack account in the channel's workspace is linked; once per person and
 * `dedupeKey`.
 */
async function enqueueAdminDms(
  tx: Database,
  binding: PausedChannel,
  dedupeKey: string,
  notice: AdminNotice,
): Promise<void> {
  const [install] = await tx
    .select({ teamId: slackInstallations.teamId, slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, binding.installationId))
    .limit(1);
  if (!install) return;
  for await (const page of approverCandidatePages(
    tx,
    binding.workspaceId,
    binding.agentId,
    null,
  )) {
    const linked = await tx
      .select({
        userId: linkedAccounts.userId,
        slackUserId: linkedAccounts.externalUserId,
        locale: users.locale,
      })
      .from(linkedAccounts)
      .innerJoin(users, eq(users.id, linkedAccounts.userId))
      .where(
        and(
          eq(linkedAccounts.workspaceId, binding.workspaceId),
          inArray(
            linkedAccounts.userId,
            page.map((candidate) => candidate.userId),
          ),
          eq(linkedAccounts.provider, "slack"),
          eq(linkedAccounts.externalTenant, install.teamId),
          eq(linkedAccounts.status, "active"),
        ),
      );
    if (linked.length === 0) continue;
    await tx
      .insert(slackOutbox)
      .values(
        linked.map((person) => {
          const locale =
            (person.locale as UserLocale | null) ?? DEFAULT_USER_LOCALE;
          return {
            id: randomUUID(),
            workspaceId: binding.workspaceId,
            agentId: binding.agentId,
            slackAppId: install.slackAppId,
            installationId: binding.installationId,
            kind: "agent_account_notice" as const,
            channelId: person.slackUserId,
            threadTs: "",
            slackUserId: null,
            sessionId: null,
            sessionLinkId: null,
            body: asWerftNotice({
              text: SLACK_NOTICE_MESSAGES[locale][notice],
              locale,
            }),
            dedupeKey: `${dedupeKey}:${person.userId}`,
          };
        }),
      )
      .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  }
}
