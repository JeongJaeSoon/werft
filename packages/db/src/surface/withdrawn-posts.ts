import {
  DEFAULT_USER_LOCALE,
  isChannelThread,
  slackAccountSaid,
} from "@werft-ai/contracts";
import {
  type AsksMembership,
  REQUEST_CANCELLED_BY_LOST_PLACE,
  REQUEST_CANCELLED_BY_SHARING,
  surfaceOutboxSaid,
  THREAD_POST_REQUEST_TOOL,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { threadHidden } from "../conversations/index.ts";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { pendingRequests, slackOutbox } from "../schema.ts";
import { waitingRequests, withdrawRequest } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { linkDetached } from "./detached-threads.ts";
import { emergencyStopHolds } from "./emergency-stop-hold.ts";
import {
  type MembershipNow,
  placesOf,
  posterInChannels,
  readBy,
  threadPosterToAsk,
} from "./thread-posts.ts";

// The posts that wait for their person's word and may go to their place no
// more: withdrawn, so nobody is asked what can no longer be done.

/**
 * Whether link `l` is where the thread `at` is answered: the thread itself,
 * or the code channel its work moved to.
 */
export const answersThread = (at: { channelId: SQL; threadTs: SQL }) => sql`(
  l.role = 'primary'
  AND ((l.channel_id = ${at.channelId} AND l.thread_id = ${at.threadTs})
    OR EXISTS (SELECT 1 FROM code_channels cc
      WHERE cc.link_id = l.id AND cc.state = 'open'
        AND cc.origin_channel_id = ${at.channelId}
        AND cc.origin_thread_ts = ${at.threadTs})))`;

/** A code channel whose work ended or left is to be archived. */
export const codeChannelOver = (installationId: SQL, channelId: SQL) => sql`
  EXISTS (SELECT 1 FROM code_channels cc
    WHERE cc.installation_id = ${installationId} AND cc.state <> 'open'
      AND cc.channel_id = ${channelId})`;

/** Whether session `sessionId`'s thread is hidden, or no session's any more. */
async function threadGone(db: Database, sessionId: string): Promise<boolean> {
  const [now] = rowsOf<{ gone: boolean }>(
    await db.execute(sql`
      SELECT ${codeChannelOver(sql`p.installation_id`, sql`p.channel_id`)}
        OR ${threadHidden({
          workspaceId: sql`p.workspace_id`,
          teamId: sql`i.team_id`,
          channelId: sql`p.channel_id`,
          threadTs: sql`p.thread_ts`,
        })}
        OR NOT EXISTS (SELECT 1 FROM session_links l
          WHERE l.installation_id = p.installation_id
            AND ${answersThread({
              channelId: sql`p.channel_id`,
              threadTs: sql`p.thread_ts`,
            })} AND NOT ${linkDetached()}) AS gone
      FROM thread_personal_sessions p
      JOIN slack_installations i ON i.id = p.installation_id
      WHERE p.session_id = ${sessionId}::uuid`),
  );
  return now?.gone === true;
}

type HeldPostDeps = {
  /** Has Slack asked again who shares the channel. */
  askSharing(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<unknown>;
  membership: AsksMembership;
  /** Where a person reads that session; null with no web address. */
  webUrl(sessionId: string): string | null;
};

/** Why a post of the session may go nowhere now; null while it may, or Slack does not say. */
async function lostFor(db: Database, sessionId: string, deps: HeldPostDeps) {
  const places = await placesOf(db, sessionId);
  if (places === null) return REQUEST_CANCELLED_BY_LOST_PLACE;
  const { thread, web, to } = places;
  if (thread !== undefined) {
    await deps
      .askSharing(to.workspaceId, to.agentId, thread.channelId)
      .catch(() => {});
  }
  if ((await readBy(db, sessionId, thread, web)) === "external") {
    return REQUEST_CANCELLED_BY_SHARING;
  }
  const membership: MembershipNow = async (question) => {
    const answer = await deps.membership(question);
    return answer === "unknowable" ? "unconfirmed" : answer;
  };
  if (web !== null) {
    const asked = await posterInChannels(db, membership, web);
    return (await asked(db, web)) === "not_member"
      ? REQUEST_CANCELLED_BY_LOST_PLACE
      : null;
  }
  if (thread === undefined) return null;
  if (await threadGone(db, sessionId)) return REQUEST_CANCELLED_BY_LOST_PLACE;
  const poster = await threadPosterToAsk(db, { ...thread, sessionId });
  return poster !== null &&
    poster !== "no_session" &&
    (await membership(poster)) === "not_member"
    ? REQUEST_CANCELLED_BY_LOST_PLACE
    : null;
}

/**
 * Withdraws the posts waiting for their person's word that may go to their
 * place no more, among `limit` of them: a few at random, so each is come to
 * in its turn. One outsiders came to read is told of to its person; whoever
 * left is told nothing. Answers how many it withdrew.
 */
export async function withdrawLostPosts(
  db: Database,
  by: { limit: number; deadline: number } & HeldPostDeps,
  sources: Parameters<typeof withdrawRequest>[2],
): Promise<number> {
  const held = await waitingRequests(
    db,
    DB_NOW,
    and(
      eq(pendingRequests.kind, "permission"),
      sql`${pendingRequests.payload} ->> 'tool' = ${THREAD_POST_REQUEST_TOOL}`,
    ),
  )
    .orderBy(sql`random()`)
    .limit(by.limit);
  let withdrawn = 0;
  for (const { requestId, sessionId, turnSequence } of held) {
    if (Date.now() >= by.deadline) break;
    const reason = await lostFor(db, sessionId, by);
    if (reason === null) continue;
    const done = await db.transaction(async (tx) => {
      if (
        !(await withdrawRequest(tx, { requestId, sessionId, reason }, sources))
      ) {
        return false;
      }
      const thread = (await placesOf(tx, sessionId))?.thread;
      if (
        reason === REQUEST_CANCELLED_BY_SHARING &&
        thread !== undefined &&
        !(await emergencyStopHolds(tx, sessionId))
      ) {
        const locale = thread.requesterLocale ?? DEFAULT_USER_LOCALE;
        const url = by.webUrl(sessionId);
        const said = slackAccountSaid(locale, "account.outsiders", {
          inChannel: isChannelThread(thread.threadTs),
        });
        await tx
          .insert(slackOutbox)
          .values({
            id: crypto.randomUUID(),
            workspaceId: thread.workspaceId,
            agentId: thread.agentId,
            slackAppId: thread.slackAppId,
            installationId: thread.installationId,
            ...surfaceOutboxSaid({
              kind: "notice",
              body: {
                ...said,
                locale,
                ...(url !== null && { link_url: url }),
              },
            }),
            channelId: thread.channelId,
            threadTs: thread.threadTs,
            slackUserId: thread.requesterSlackUserId,
            sessionId,
            sessionLinkId: null,
            dedupeKey: `thread_post_none:${sessionId}:${turnSequence}`,
          })
          .onConflictDoNothing({ target: slackOutbox.dedupeKey });
      }
      await wakeSlack(tx, "outbox");
      return true;
    });
    if (done) withdrawn += 1;
  }
  return withdrawn;
}
