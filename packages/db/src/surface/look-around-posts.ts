import {
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
  slackNoticeText,
  type TaskProposalId,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  ConversationTaskDraft,
  SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { noticeLocale } from "./notice-locale.ts";

export const lookAroundPostKey = (runId: string) => `look_around_post:${runId}`;
export const lookAroundProposalKey = (proposalId: string) =>
  `look_around_proposal:${proposalId}`;

type Owed = {
  id: TaskProposalId;
  run_id: string;
  run_count: number;
  draft: ConversationTaskDraft;
  workspace_id: string;
  agent_id: string;
  installation_id: string;
  channel_id: string;
  routine_name: string;
  app_id: string | null;
  locale: UserLocale | null;
  has_post: boolean;
  /** The post's ts once Slack has it. */
  post_ts: string | null;
};

/** A card's words: the draft's goal, and how a person would know it is done. */
export function lookAroundCardText(
  locale: UserLocale,
  draft: ConversationTaskDraft,
): string {
  return `${draft.goal}\n\n${SLACK_NOTICE_MESSAGES[locale].lookAroundDoneWhen} ${draft.doneWhen}`;
}

/**
 * Posts what look-around runs that are over proposed, at the top of each
 * routine's channel: a run's one proposal as its card there; more than one
 * under one post listing them, the most important first, each card in its
 * thread once the post is in Slack, in that order. A proposal open past its time, of a run still open, or of an agent
 * with no Slack app in the install is not posted. Every row is keyed, so
 * asking again writes nothing twice.
 */
export function createPostgresLookAroundPosts(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): (limit: number) => Promise<void> {
  return async (limit) => {
    const owed = rowsOf<Owed>(
      await db.execute(sql`
        SELECT p.id, p.routine_run_id AS run_id, p.draft, p.workspace_id,
          p.agent_id, r.installation_id, r.channel_id, r.name AS routine_name,
          count(*) OVER (PARTITION BY p.routine_run_id)::int AS run_count,
          sa.id AS app_id,
          ${noticeLocale(
            sql`a.active_release_id`,
            sql`(SELECT u.locale FROM users u WHERE u.id = r.created_by_user_id)`,
          )} AS locale,
          post.dedupe_key IS NOT NULL AS has_post,
          CASE WHEN post.status = 'sent' THEN post.slack_ts END AS post_ts
        FROM task_proposals p
        JOIN routine_runs rr ON rr.id = p.routine_run_id AND rr.state <> 'open'
        JOIN routines r ON r.id = rr.routine_id
          AND r.agent_id = p.agent_id AND r.workspace_id = p.workspace_id
        JOIN agents a ON a.id = p.agent_id
        LEFT JOIN slack_installations i ON i.id = r.installation_id
        LEFT JOIN slack_apps sa ON sa.app_id = i.app_id
          AND sa.agent_id = p.agent_id
        LEFT JOIN slack_outbox post
          ON post.dedupe_key = 'look_around_post:' || p.routine_run_id::text
        WHERE p.source_kind = 'look_around' AND p.state = 'open'
          AND p.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM slack_outbox card
            WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text)
        ORDER BY CASE p.importance WHEN 'high' THEN 0 WHEN 'low' THEN 2
          ELSE 1 END, p.opened_at, p.id
        LIMIT ${limit}`),
    );
    for (const row of owed) {
      if (row.app_id === null) continue;
      const locale = row.locale ?? DEFAULT_USER_LOCALE;
      const place = {
        workspaceId: row.workspace_id,
        agentId: row.agent_id,
        appId: row.app_id,
        installationId: row.installation_id,
        channelId: row.channel_id,
        surfaceUserId: null,
        sessionLinkId: null,
        sessionId: null,
      };
      const card = (threadTs: string) =>
        outbox.enqueue({
          ...place,
          kind: "look_around_proposal",
          threadTs,
          body: {
            text: lookAroundCardText(locale, row.draft),
            proposal_id: row.id,
            locale,
          },
          dedupeKey: lookAroundProposalKey(row.id),
        });
      if (row.has_post) {
        // Its run's post went up first: the card goes in its thread once
        // Slack has it, and never at the top in its place.
        if (row.post_ts !== null) await card(row.post_ts);
        continue;
      }
      if (row.run_count === 1) {
        await card("");
        continue;
      }
      // Every proposal of the run asks for the one post: its key keeps it one.
      const goals = owed
        .filter((other) => other.run_id === row.run_id)
        .map((other, index) => `${index + 1}. ${other.draft.goal}`);
      const heading = slackNoticeText(locale, {
        message: "lookAroundPostHeading",
        count: row.run_count,
      }).replaceAll("{name}", row.routine_name);
      await outbox.enqueue({
        ...place,
        kind: "look_around_post",
        threadTs: "",
        body: { text: [heading, "", ...goals].join("\n"), locale },
        dedupeKey: lookAroundPostKey(row.run_id),
      });
    }
  };
}
