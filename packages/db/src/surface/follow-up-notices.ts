import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type FollowUpLine,
  type FollowUpRecord,
  type FollowUpStore,
  type FollowUpWake,
  type FollowUpWakeInput,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresFollowUpStore } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./mention-turn-retries.ts";
import { noticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** One "server was down" line per follow-up. */
export const followUpDownKey = (followUpId: string) =>
  `follow-up-down:${followUpId}`;

/**
 * One "cancelled" line per follow-up. Under the retry line's prefix, so it is
 * not read as something that went out of the turn that wrote it.
 */
export const followUpCancelledKey = (followUpId: string) =>
  `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-cancelled:${followUpId}`;

/**
 * The follow-ups as a turn's tool writes them: a cancel says so with a grey
 * line in its thread, both or neither, as the turn may end without a word.
 */
export function createPostgresToldFollowUps(db: Database): FollowUpStore {
  return {
    ...createPostgresFollowUpStore(db),
    cancelAtomic: (input) =>
      db.transaction(async (tx) => {
        const cancelled =
          await createPostgresFollowUpStore(tx).cancelAtomic(input);
        if (cancelled === null) return null;
        const { followUp } = cancelled;
        // No line where the agent is no longer in the channel.
        const [line] = rowsOf<FollowUpLine>(
          await tx.execute(sql`
            SELECT b.installation_id AS "installationId",
              tp.slack_channel_id AS "channelId",
              tp.slack_thread_ts AS "threadTs"
            FROM conversation_topics tp
            JOIN surface_bindings b ON b.external_surface_id = tp.slack_channel_id
              AND b.agent_id = ${followUp.agentId}::uuid
              AND b.surface = 'slack' AND b.revoked_at IS NULL
            JOIN slack_installations i ON i.id = b.installation_id
              AND i.team_id = tp.slack_team_id
            WHERE tp.id = ${followUp.topicId}::uuid`),
        );
        if (line !== undefined) {
          await createPostgresFollowUpLines(
            tx,
            createPostgresSlackOutboxStore(tx),
          )(followUp, line, "followUpCancelled");
        }
        return cancelled;
      }),
  };
}

/**
 * Closes a follow-up past the grace of its time: judged as any due one is,
 * and when it would have woken, dropped as the server's down time with its
 * grey line, both or neither. `dryRun` judges alone.
 */
export function createPostgresLateFollowUps(db: Database) {
  return (
    followUp: Pick<
      FollowUpRecord,
      "id" | "workspaceId" | "agentId" | "armedTurnId"
    >,
    input: Pick<
      FollowUpWakeInput,
      "block" | "asker" | "sharing" | "dryRun" | "claimMs"
    >,
  ): Promise<FollowUpWake> =>
    db.transaction(async (tx) => {
      const closed = await createPostgresFollowUpStore(tx).wakeAtomic({
        ...input,
        id: followUp.id,
        workspaceId: followUp.workspaceId,
        late: true,
        turn: null,
      });
      if (
        !input.dryRun &&
        closed.outcome === "dropped" &&
        closed.reason === "server_down" &&
        closed.line !== null
      ) {
        await createPostgresFollowUpLines(
          tx,
          createPostgresSlackOutboxStore(tx),
        )(followUp, closed.line, "followUpServerDown");
      }
      return closed;
    });
}

const LINE_KEYS = {
  followUpServerDown: followUpDownKey,
  followUpCancelled: followUpCancelledKey,
};

/**
 * The grey line a follow-up leaves in its thread, once of each kind, in the
 * language the agent's notices take: Werft's own words, never its note and
 * never at the top of the channel. Named by its arming turn, whose
 * conversation it is of.
 */
function createPostgresFollowUpLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
) {
  return async (
    followUp: Pick<
      FollowUpRecord,
      "id" | "workspaceId" | "agentId" | "armedTurnId"
    >,
    line: FollowUpLine,
    message: keyof typeof LINE_KEYS,
  ): Promise<void> => {
    const [said] = rowsOf<{
      slack_app_id: string | null;
      locale: UserLocale | null;
    }>(
      await db.execute(sql`
        SELECT (SELECT sa.id FROM slack_installations i
            JOIN slack_apps sa ON sa.app_id = i.app_id
            WHERE i.id = ${line.installationId}::uuid
              AND sa.agent_id = ${followUp.agentId}::uuid) AS slack_app_id,
          ${noticeLocale(
            sql`(SELECT a.active_release_id FROM agents a WHERE a.id = ${followUp.agentId}::uuid)`,
            sql`NULL`,
          )} AS locale`),
    );
    // The agent's app is gone: there is no one to say it as.
    if (said?.slack_app_id == null) return;
    const locale = said.locale ?? DEFAULT_USER_LOCALE;
    await outbox.enqueue({
      workspaceId: followUp.workspaceId,
      agentId: followUp.agentId,
      appId: said.slack_app_id,
      installationId: line.installationId,
      kind: "conversation_reply",
      channelId: line.channelId,
      threadTs: line.threadTs,
      surfaceUserId: null,
      sessionLinkId: null,
      sessionId: null,
      body: asWerftNotice({
        text: slackNoticeText(locale, { message }),
        locale,
      }),
      dedupeKey: LINE_KEYS[message](followUp.id),
      conversationTurnId: followUp.armedTurnId,
    });
  };
}
