import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type TaskProposalId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ConversationTaskDraft,
  type SurfaceOutboxWriter,
  storedSourceSet,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  createPostgresConversationStore,
  deleteProposalRows,
  liveHome,
  lookAroundSources,
  lookedAtChannels,
  offered,
  proposalOfHidden,
  watchedOtherChannels,
  withdrawUnpostedLookArounds,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessionCleanedUp } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { startsOf } from "./conversation-proposals.ts";
import { cardLocale, noticeLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

export const lookAroundPostKey = (runId: string) => `look_around_post:${runId}`;
export const lookAroundProposalKey = (proposalId: string) =>
  `look_around_proposal:${proposalId}`;

/**
 * Deletes look-around proposals, named by a subquery of their ids, with what
 * they post or posted: each one's card, and its run's list. A list that names
 * others still kept loses its text once it may be in Slack, as a list written
 * again would go up twice; one that is not yet is written again without them.
 * Messages in Slack stay. Answers how many proposals and outbox rows went.
 */
export async function deleteLookAroundProposals(
  tx: Database,
  ids: SQL,
): Promise<{ proposals: number; posts: number }> {
  // The posts before their proposals, as a send takes them.
  await tx.execute(sql`
    SELECT 1 FROM slack_outbox o WHERE o.dedupe_key IN (
      SELECT unnest(ARRAY['look_around_proposal:' || p.id::text,
        'look_around_post:' || p.routine_run_id::text])
      FROM task_proposals p
      WHERE p.source_kind = 'look_around' AND p.id IN ${ids})
    ORDER BY o.id FOR UPDATE`);
  const gone = await deleteProposalRows(tx, ids);
  if (gone.length === 0) return { proposals: 0, posts: 0 };
  const keys = (of: string[]) =>
    sql`(${sql.join(
      [...new Set(of)].map((key) => sql`${key}`),
      sql`, `,
    )})`;
  const lists = keys(gone.map((row) => lookAroundPostKey(row.run_id)));
  const kept = sql`EXISTS (SELECT 1 FROM task_proposals p
    WHERE o.dedupe_key = 'look_around_post:' || p.routine_run_id::text)`;
  const wentUp = sql`o.status IN ('sending', 'sent', 'uncertain')`;
  await tx.execute(sql`
    UPDATE slack_outbox o SET body = jsonb_set(o.body, '{text}', '""')
    WHERE o.dedupe_key IN ${lists} AND ${wentUp} AND ${kept}`);
  const posts = rowsOf(
    await tx.execute(sql`
      DELETE FROM slack_outbox o
      WHERE o.dedupe_key IN ${keys(gone.map((row) => lookAroundProposalKey(row.id)))}
        OR (o.dedupe_key IN ${lists} AND NOT (${wentUp} AND ${kept}))
      RETURNING o.id`),
  );
  return { proposals: gone.length, posts: posts.length };
}

/** The language a look-around proposal's card was posted in; null for none. */
export async function lookAroundCardLocale(
  db: Database,
  proposalId: string,
): Promise<UserLocale | null> {
  const [card] = rowsOf<{ locale: UserLocale | null }>(
    await db.execute(sql`
      SELECT body ->> 'locale' AS locale FROM slack_outbox
      WHERE dedupe_key = ${lookAroundProposalKey(proposalId)}`),
  );
  return card?.locale ?? null;
}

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
  fixed_locale: UserLocale | null;
  /** Who made the routine reads Werft in it. */
  maker_locale: UserLocale | null;
  /** Its run's post in Slack; null before one is asked for. */
  post_ts: string | null;
};

/**
 * Posts what look-around runs that are over proposed, at the top of each
 * routine's channel, or, of a run that watched any other channel, of the
 * agent's home channel, for members alone: a run's one proposal as its card
 * there; more than one under one post listing them, the most important first,
 * each card in its thread once the post is in Slack, in that order. A proposal
 * open past its time, of a run still open, of one whose session was cleaned up,
 * of an agent with no Slack app in the install, or whose run's post is not in
 * Slack is not posted, nor does it take one of the `limit` places. Every row is
 * keyed, so asking again writes nothing twice.
 */
export function createPostgresLookAroundPosts(
  db: Database,
): (limit: number) => Promise<void> {
  const conversations = createPostgresConversationStore(db);
  // Written with its proposals held: an emergency stop that withdraws them
  // waits and cancels the row, or came first, and nothing is written.
  const enqueue = (
    ids: readonly TaskProposalId[],
    row: Parameters<SurfaceOutboxWriter["enqueue"]>[0],
  ) =>
    db.transaction(async (tx) => {
      const open = rowsOf(
        await tx.execute(sql`
          SELECT 1 FROM task_proposals
          WHERE id = ANY(${`{${ids.join(",")}}`}::uuid[]) AND state = 'open'
          ORDER BY id FOR SHARE`),
      );
      if (open.length < ids.length) return;
      await createPostgresSlackOutboxStore(tx).enqueue(row);
    });
  return async (limit) => {
    await withdrawUnpostedLookArounds(db);
    const owed = rowsOf<Owed>(
      await db.execute(sql`
        SELECT p.id, p.routine_run_id AS run_id, p.draft, p.workspace_id,
          p.agent_id, r.installation_id, i.team_id, place.channel_id,
          place.members_only, r.name AS routine_name,
          ${lookedAtChannels} AS looked_at,
          count(*) OVER (PARTITION BY p.routine_run_id)::int AS run_count,
          sa.id AS app_id,
          ${noticeLocale(sql`a.active_release_id`, sql`NULL`)} AS fixed_locale,
          (SELECT u.locale FROM users u WHERE u.id = r.created_by_user_id)
            AS maker_locale,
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
          AND p.expires_at > now() AND NOT ${proposalOfHidden()}
          AND (post.id IS NULL OR post.status = 'sent')
          AND NOT ${sessionCleanedUp(sql`rr.session_id`)}
          AND NOT EXISTS (SELECT 1 FROM slack_outbox card
            WHERE card.dedupe_key = 'look_around_proposal:' || p.id::text)
        ORDER BY CASE p.importance WHEN 'high' THEN 0 WHEN 'low' THEN 2
          ELSE 1 END, p.opened_at, p.id
        LIMIT ${limit}`),
    );
    for (const row of owed) {
      const localeOf = (words: string) =>
        cardLocale(row.fixed_locale, words, row.maker_locale) ??
        DEFAULT_USER_LOCALE;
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
      const sourcesOf = async (ids: readonly TaskProposalId[]) =>
        storedSourceSet(await lookAroundSources(db, row.run_id, ids));
      const card = async (threadTs: string) =>
        enqueue([row.id], {
          ...place,
          sources: await sourcesOf([row.id]),
          proposalIds: [row.id],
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
            locale: localeOf(offered(row.draft)),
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
      const listed = owed.filter((other) => other.run_id === row.run_id);
      const offers = listed.map(
        (other, index) => `${index + 1}. ${offered(other.draft)}`,
      );
      const locale = localeOf(
        listed.map((other) => offered(other.draft)).join("\n"),
      );
      const heading = slackNoticeText(locale, {
        message: "lookAroundPostHeading",
        count: row.run_count,
      }).replaceAll("{name}", row.routine_name);
      const ids = listed.map(({ id }) => id);
      await enqueue(ids, {
        ...place,
        sources: await sourcesOf(ids),
        proposalIds: ids,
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
