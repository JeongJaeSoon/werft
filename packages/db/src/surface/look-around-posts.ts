import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type TaskProposalId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ConversationTaskDraft,
  LOOK_AROUND_CHANNEL_SHARED_CODE,
  LOOK_AROUND_SHARING_UNCONFIRMED_CODE,
  OUTSIDERS_PRESENT_CODE,
  OUTSIDERS_UNCONFIRMED_CODE,
  type SurfaceOutboxWriter,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  createPostgresConversationStore,
  lookedAtChannels,
  offered,
  watchedOtherChannels,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { startsOf } from "./conversation-proposals.ts";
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
  team_id: string;
  channel_id: string;
  /** Its run watched other channels: no guest may read it. */
  members_only: boolean;
  looked_at: { id: string }[];
  routine_name: string;
  app_id: string;
  locale: UserLocale | null;
  /** Its run's post in Slack; null before one is asked for. */
  post_ts: string | null;
};

// The agent's home channel in the routine `r`'s install.
const homeOf = (more: SQL = sql``) => sql`(
  SELECT h.external_surface_id FROM surface_bindings h
  WHERE h.agent_id = r.agent_id AND h.installation_id = r.installation_id
    AND h.surface = 'slack' AND h.home AND h.status = 'ready'
    AND h.revoked_at IS NULL ${more})`;
const liveHome = homeOf(sql`AND h.mode <> 'off'`);

/**
 * Withdraws the open proposals whose card, or the post it was to go under,
 * did not go up: nobody saw them, and an open one would keep a later run from
 * proposing the same thing. So is one for the agent's home channel while there
 * is none to post in. One for its routine's own channel held back for who
 * shares it stays, as does any whose send may have reached Slack:
 * `missing_ts` is one Slack took without naming its post.
 */
async function withdrawUnposted(db: Database): Promise<void> {
  await db.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason = CASE
        WHEN o.error_code IN (${LOOK_AROUND_CHANNEL_SHARED_CODE},
          ${OUTSIDERS_PRESENT_CODE}) THEN 'home_outsiders'
        WHEN o.error_code IN (${LOOK_AROUND_SHARING_UNCONFIRMED_CODE},
          ${OUTSIDERS_UNCONFIRMED_CODE}) THEN 'home_unconfirmed'
        ELSE 'unposted' END
    FROM slack_outbox o, routine_runs rr, routines r
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND rr.id = p.routine_run_id AND r.id = rr.routine_id
      AND o.dedupe_key IN ('look_around_proposal:' || p.id::text,
        'look_around_post:' || p.routine_run_id::text)
      AND o.status = 'failed'
      AND coalesce(o.error_code, '') <> 'missing_ts'
      AND (${watchedOtherChannels} OR coalesce(o.error_code, '') NOT IN (
        ${LOOK_AROUND_CHANNEL_SHARED_CODE},
        ${LOOK_AROUND_SHARING_UNCONFIRMED_CODE}))`);
  await db.execute(sql`
    UPDATE task_proposals p SET state = 'withdrawn', ended_at = now(),
      withdrawn_reason =
        CASE WHEN ${homeOf()} IS NULL THEN 'no_home' ELSE 'home_off' END
    FROM routine_runs rr, routines r
    WHERE p.source_kind = 'look_around' AND p.state = 'open'
      AND p.expires_at > now()
      AND rr.id = p.routine_run_id AND rr.state <> 'open'
      AND r.id = rr.routine_id
      AND ${watchedOtherChannels} AND ${liveHome} IS NULL
      AND NOT EXISTS (SELECT 1 FROM slack_outbox o
        WHERE o.dedupe_key IN ('look_around_proposal:' || p.id::text,
          'look_around_post:' || p.routine_run_id::text))`);
}

/**
 * Posts what look-around runs that are over proposed, at the top of each
 * routine's channel, or, of a run that watched any other channel, of the
 * agent's home channel, for members alone: a run's one proposal as its card
 * there; more than one under one post listing them, the most important first,
 * each card in its thread once the post is in Slack, in that order. A proposal
 * open past its time, of a run still open, of an agent with no Slack app in the
 * install, or whose run's post is not in Slack is not posted, nor does it take
 * one of the `limit` places. Every row is keyed, so asking again writes nothing
 * twice.
 */
export function createPostgresLookAroundPosts(
  db: Database,
  outbox: Pick<SurfaceOutboxWriter, "enqueue">,
): (limit: number) => Promise<void> {
  const conversations = createPostgresConversationStore(db);
  return async (limit) => {
    await withdrawUnposted(db);
    const owed = rowsOf<Owed>(
      await db.execute(sql`
        SELECT p.id, p.routine_run_id AS run_id, p.draft, p.workspace_id,
          p.agent_id, r.installation_id, i.team_id, place.channel_id,
          place.members_only, r.name AS routine_name,
          ${lookedAtChannels} AS looked_at,
          count(*) OVER (PARTITION BY p.routine_run_id)::int AS run_count,
          sa.id AS app_id,
          ${noticeLocale(
            sql`a.active_release_id`,
            sql`(SELECT u.locale FROM users u WHERE u.id = r.created_by_user_id)`,
          )} AS locale,
          post.slack_ts AS post_ts
        FROM task_proposals p
        JOIN routine_runs rr ON rr.id = p.routine_run_id AND rr.state <> 'open'
        JOIN routines r ON r.id = rr.routine_id
          AND r.agent_id = p.agent_id AND r.workspace_id = p.workspace_id
        JOIN agents a ON a.id = p.agent_id
        JOIN slack_installations i ON i.id = r.installation_id
        JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = p.agent_id
        LEFT JOIN slack_outbox post
          ON post.dedupe_key = 'look_around_post:' || p.routine_run_id::text
        JOIN LATERAL (SELECT watched.others AS members_only,
            CASE WHEN watched.others
              THEN coalesce(post.channel_id, ${liveHome})
              ELSE r.channel_id END AS channel_id
          FROM (SELECT ${watchedOtherChannels} AS others) watched) place
          ON place.channel_id IS NOT NULL
        WHERE p.source_kind = 'look_around' AND p.state = 'open'
          AND p.expires_at > now()
          AND (post.id IS NULL OR post.status = 'sent')
          AND NOT EXISTS (SELECT 1 FROM slack_outbox card
            WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text)
        ORDER BY CASE p.importance WHEN 'high' THEN 0 WHEN 'low' THEN 2
          ELSE 1 END, p.opened_at, p.id
        LIMIT ${limit}`),
    );
    for (const row of owed) {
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
            text: offered(row.draft),
            proposal_id: row.id,
            starts: startsOf(row.draft, threadTs !== ""),
            ...(row.looked_at.length > 0 && {
              looked_at: row.looked_at.map(({ id }) => id),
            }),
            ...(row.members_only && { members_only: true }),
            locale,
          },
          dedupeKey: lookAroundProposalKey(row.id),
        });
      if (row.post_ts !== null || row.run_count === 1) {
        // Its task opens under the channel's conversation, which the home
        // channel may not have yet; the routine's own has since its first run.
        if (row.members_only) {
          await conversations.findOrCreateConversation({
            kind: "channel",
            workspaceId: row.workspace_id,
            agentId: row.agent_id,
            teamId: row.team_id,
            channelId: row.channel_id,
          });
        }
        await card(row.post_ts ?? "");
        continue;
      }
      // Every proposal of the run asks for the one post: its key keeps it one.
      const offers = owed
        .filter((other) => other.run_id === row.run_id)
        .map((other, index) => `${index + 1}. ${offered(other.draft)}`);
      const heading = slackNoticeText(locale, {
        message: "lookAroundPostHeading",
        count: row.run_count,
      }).replaceAll("{name}", row.routine_name);
      await outbox.enqueue({
        ...place,
        kind: "look_around_post",
        threadTs: "",
        body: {
          text: [heading, "", ...offers].join("\n"),
          ...(row.members_only && { members_only: true }),
          locale,
        },
        dedupeKey: lookAroundPostKey(row.run_id),
      });
    }
  };
}
