import { createHash, randomUUID } from "node:crypto";
import { parseRequestId, WERFT_MCP_SERVER } from "@werft-ai/contracts";
import { THREAD_POST_TOOL, type ThreadPostStore } from "@werft-ai/platform";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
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
      channelId: p.channelId,
      threadTs: p.threadTs,
      requesterUserId: p.requesterUserId,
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

    post(input) {
      const { sessionId, attemptId } = input;
      return db.transaction(async (tx) => {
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
    },
  };
}
