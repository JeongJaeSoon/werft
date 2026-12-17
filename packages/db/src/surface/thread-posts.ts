import { createHash, randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  parseRequestId,
  slackNoticeText,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  personalPostMode,
  THREAD_POST_TOOL,
  type ThreadPostMode,
  type ThreadPostStore,
} from "@werft-ai/platform";
import { and, eq, ne, sql } from "drizzle-orm";
import { createPostgresPersonalMcpReviewSetting } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  slackApps,
  slackInstallations,
  slackOutbox,
  threadPersonalSessions,
  users,
} from "../schema.ts";
import {
  expression,
  holdAttemptFence,
  insertRequestReceipt,
  requestAttemptRelaunch,
  runningTurnId,
  sessionsJoined,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { sessionSlackPlace } from "./session-slack-place.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * One post per thread, session and text: the same text again, from a call
 * made twice or sent twice, writes nothing.
 */
export const threadPostDedupeKey = (post: {
  channelId: string;
  threadTs: string;
  sessionId: string;
  text: string;
}) =>
  `thread_post:${post.channelId}:${post.threadTs}:${post.sessionId}:${sha256(post.text)}`;

// One refusal receipt for an attempt's turn and reason, however often the
// call is made again: a UUID made of their hash.
const refusalId = (parts: readonly (string | null)[]) => {
  const hex = sha256(JSON.stringify(parts));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const joinedSessions = sessionsJoined();

/**
 * The thread a session is attached to, with who it posts as: its requester,
 * by their Werft name. None for a session attached to no thread, one whose
 * requester is gone, or one whose install was revoked.
 */
async function attachedThread(db: Database, sessionId: string) {
  const p = threadPersonalSessions;
  const [row] = await db
    .select({
      ownerId: joinedSessions.ownerId,
      workspaceId: p.workspaceId,
      agentId: p.agentId,
      slackAppId: slackApps.id,
      installationId: p.installationId,
      teamId: slackInstallations.teamId,
      channelId: p.channelId,
      threadTs: p.threadTs,
      requesterUserId: p.requesterUserId,
      postMode: p.postMode,
      unmarkedAttemptId: p.unmarkedAttemptId,
      postedBy: users.displayName,
      locale: sessionNoticeLocale(
        expression(sql`"thread_personal_sessions"."session_id"`),
        sql`${p.requesterUserId}`,
      ),
    })
    .from(p)
    .innerJoin(joinedSessions.table, eq(joinedSessions.id, p.sessionId))
    .innerJoin(slackInstallations, eq(slackInstallations.id, p.installationId))
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .innerJoin(users, eq(users.id, p.requesterUserId))
    .where(
      and(eq(p.sessionId, sessionId), ne(slackInstallations.status, "revoked")),
    )
    .limit(1);
  // Every post says who posted it: no name, no post.
  return row === undefined || row.postedBy.trim() === "" ? undefined : row;
}

/**
 * How the session posts now, by the one function that decides it. Whether
 * the channel has a guest is not read here: whoever starts the session's
 * turn reads it and writes a `review` it calls for on the attachment.
 */
async function postModeNow(
  db: Database,
  to: { workspaceId: string; postMode: ThreadPostMode },
): Promise<ThreadPostMode> {
  return personalPostMode({
    chosen: to.postMode,
    reviewAll: await createPostgresPersonalMcpReviewSetting(db).reviewAll(
      to.workspaceId,
    ),
    guests: "absent",
  });
}

/**
 * The one line a held-back post leaves its requester, to them alone in the
 * thread and once for the attempt's turn. Nothing of the text is in it. A
 * requester with no Slack account linked to the thread's team gets none.
 */
async function tellRequesterUnreviewed(
  tx: Database,
  to: NonNullable<Awaited<ReturnType<typeof attachedThread>>>,
  held: { sessionId: string; attemptId: string; turnId: string | null },
): Promise<void> {
  const [account] = await tx
    .select({ slackUserId: linkedAccounts.externalUserId })
    .from(linkedAccounts)
    .where(
      and(
        eq(linkedAccounts.workspaceId, to.workspaceId),
        eq(linkedAccounts.userId, to.requesterUserId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.externalTenant, to.teamId),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .limit(1);
  if (account === undefined) return;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: to.workspaceId,
      agentId: to.agentId,
      slackAppId: to.slackAppId,
      installationId: to.installationId,
      kind: "notice",
      channelId: to.channelId,
      threadTs: to.threadTs,
      slackUserId: account.slackUserId,
      sessionId: held.sessionId,
      sessionLinkId: null,
      body: {
        text: slackNoticeText(to.locale ?? DEFAULT_USER_LOCALE, {
          message: "threadPostUnreviewed",
        }),
        ...(to.locale === null ? {} : { locale: to.locale }),
      },
      dedupeKey: `thread_post_unreviewed:${held.sessionId}:${held.attemptId}:${held.turnId ?? "-"}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (row) await wakeSlack(tx, "outbox");
}

/** The posts of attached personal sessions; pass a transaction to share it. */
export function createPostgresThreadPostStore(db: Database): ThreadPostStore {
  return {
    async target(sessionId) {
      const to = await attachedThread(db, sessionId);
      if (to === undefined) return null;
      return {
        workspaceId: to.workspaceId,
        agentId: to.agentId,
        channelId: to.channelId,
        place: await sessionSlackPlace(db, { ...to, sessionId }),
      };
    },

    listed({ sessionId, attemptId }) {
      return db.transaction(async (tx) => {
        const to = await attachedThread(tx, sessionId);
        if (to === undefined) return "review";
        // An attempt that lost the session is told the strict way and is
        // not kept: the column names the attempt that runs the session.
        if (await holdAttemptFence(tx, { sessionId, attemptId })) {
          return "review";
        }
        const mode = await postModeNow(tx, to);
        // Kept only when listed unmarked, and never taken back by a later
        // listing: whichever entry the attempt's engine holds, its calls
        // are held to the loosest one it was given.
        if (mode === "allow" && to.unmarkedAttemptId !== attemptId) {
          await tx
            .update(threadPersonalSessions)
            .set({ unmarkedAttemptId: attemptId })
            .where(eq(threadPersonalSessions.sessionId, sessionId));
        }
        return mode;
      });
    },

    async post(input) {
      const { sessionId, attemptId } = input;
      const outcome = await db.transaction(async (tx) => {
        // The session and attempt rows first, in a fence's order: a call of
        // an attempt that lost the session posts nothing.
        if (await holdAttemptFence(tx, { sessionId, attemptId })) {
          return "fenced";
        }
        const to = await attachedThread(tx, sessionId);
        if (to === undefined) return "not_attached";
        const turnId = await runningTurnId(tx, { sessionId, attemptId });
        const receipt = {
          ownerId: to.ownerId,
          operation: "call_mcp",
          targetRef: {
            session_id: sessionId,
            turn_id: turnId,
            request_id: input.requestId,
          },
          actor: {
            principal: { kind: "user" as const, id: to.requesterUserId },
            actor_user_id: to.requesterUserId,
            agent_id: to.agentId,
          },
          requestId: parseRequestId(input.requestId),
        };
        // Who posted and where; never the text, which an administrator
        // reading receipts is not shown.
        const result = {
          attempt_id: attemptId,
          server_id: WERFT_MCP_SERVER,
          tool: THREAD_POST_TOOL,
          posted_by: to.requesterUserId,
          channel_id: to.channelId,
          thread_ts: to.threadTs,
        };
        // Read here, in the post's own transaction: a channel another
        // organization came to share since the request takes no post.
        const place = await sessionSlackPlace(tx, { ...to, sessionId });
        if (place !== "internal") {
          const refused = place === "external" ? "external" : "unconfirmed";
          const reason = `thread_place_${refused}`;
          await insertRequestReceipt(tx, {
            ...receipt,
            id: refusalId([attemptId, turnId, reason]),
            status: "failed",
            result: { ...result, reason },
            error: {
              code: "FORBIDDEN",
              message:
                refused === "external"
                  ? "The thread's channel is shared with another organization"
                  : "Slack did not confirm that the thread's channel is not shared with another organization",
            },
          }).onConflictDoNothing();
          return refused;
        }
        // The way the session posts, worked out again at every call. The
        // attempt's engine listed the tool unmarked and keeps that entry, so
        // nobody was asked about this call: once the session posts after
        // review, it posts nothing, whatever the turn or the text.
        if (
          to.unmarkedAttemptId === attemptId &&
          (await postModeNow(tx, to)) === "review"
        ) {
          const reason = "post_unreviewed";
          await insertRequestReceipt(tx, {
            ...receipt,
            id: refusalId([attemptId, turnId, reason]),
            status: "failed",
            result: { ...result, reason },
            error: {
              code: "FORBIDDEN",
              message:
                "The session's posts wait for its requester's review, and nobody was asked about this call",
            },
          }).onConflictDoNothing();
          await tellRequesterUnreviewed(tx, to, {
            sessionId,
            attemptId,
            turnId,
          });
          return "unreviewed";
        }
        const dedupeKey = threadPostDedupeKey({ ...to, ...input });
        const [row] = await tx
          .insert(slackOutbox)
          .values({
            id: randomUUID(),
            workspaceId: to.workspaceId,
            agentId: to.agentId,
            slackAppId: to.slackAppId,
            installationId: to.installationId,
            kind: "thread_post",
            channelId: to.channelId,
            threadTs: to.threadTs,
            slackUserId: null,
            sessionId,
            // The session has no link: the thread is its attachment's.
            sessionLinkId: null,
            body: {
              text: input.text,
              posted_by: to.postedBy,
              ...(to.locale === null ? {} : { locale: to.locale }),
            },
            dedupeKey,
          })
          .onConflictDoNothing({ target: slackOutbox.dedupeKey })
          .returning({ id: slackOutbox.id });
        if (!row) {
          // Pending, sending or uncertain may yet be (or be) in the thread;
          // a failed row is the outbox's end and is never sent again.
          const [earlier] = await tx
            .select({ status: slackOutbox.status })
            .from(slackOutbox)
            .where(eq(slackOutbox.dedupeKey, dedupeKey));
          return earlier?.status === "failed" ? "undelivered" : "duplicate";
        }
        await insertRequestReceipt(tx, {
          ...receipt,
          id: randomUUID(),
          status: "accepted",
          result,
        });
        await wakeSlack(tx, "outbox");
        return "posted";
      });
      // Only the engine's change at the turn's end rests on this mark: every
      // call is refused by what it reads itself. Asked after the refusal's
      // transaction: inside it, two refusals of one attempt would each hold
      // the fence's share lock the other's write waits on.
      if (outcome === "unreviewed") {
        await requestAttemptRelaunch(db, { sessionId, attemptId });
      }
      return outcome;
    },
  };
}
