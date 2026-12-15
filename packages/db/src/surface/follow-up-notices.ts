import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type FollowUpLine,
  type FollowUpRecord,
  type FollowUpWake,
  type FollowUpWakeInput,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresFollowUpStore } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** One "server was down" line per follow-up. */
export const followUpDownKey = (followUpId: string) =>
  `follow-up-down:${followUpId}`;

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
    input: Pick<FollowUpWakeInput, "block" | "asker" | "dryRun" | "claimMs">,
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
        await createPostgresFollowUpDownLines(
          tx,
          createPostgresSlackOutboxStore(tx),
        )(followUp, closed.line);
      }
      return closed;
    });
}

/**
 * The grey line a follow-up the server let pass leaves in its thread, once,
 * in the language the agent's notices take: Werft's own words, never at the
 * top of the channel. Named by its arming turn, whose conversation it is of.
 */
export function createPostgresFollowUpDownLines(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
) {
  return async (
    followUp: Pick<
      FollowUpRecord,
      "id" | "workspaceId" | "agentId" | "armedTurnId"
    >,
    line: FollowUpLine,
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
        text: slackNoticeText(locale, { message: "followUpServerDown" }),
        locale,
      }),
      dedupeKey: followUpDownKey(followUp.id),
      conversationTurnId: followUp.armedTurnId,
    });
  };
}
