import { createHash, randomUUID } from "node:crypto";
import {
  authorizationSubjectSchema,
  DEFAULT_USER_LOCALE,
  parseRequestId,
  slackAccountUsedLine,
  slackOwnAccountText,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  personalPostMode,
  type StoredSourceSet,
  surfaceOutboxSaid,
  THREAD_POST_REQUEST_TOOL,
  THREAD_POST_TOOL,
  type ThreadPostMode,
  type ThreadPostOutcome,
  type ThreadPostStore,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { holdsUnseen, maskForReader } from "@werft-ai/system";
import { and, eq, ne, sql } from "drizzle-orm";
import { createPostgresPersonalMcpReviewSetting } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  slackApps,
  slackInstallations,
  slackOutbox,
  threadPersonalSessions,
  turns,
  users,
} from "../schema.ts";
import {
  expression,
  holdAttemptFence,
  insertRequestReceipt,
  ownAccountServersOf,
  requestAttemptRelaunch,
  runningTurnId,
  sessionsJoined,
  spendCallApproval,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import {
  mayBeInSlack,
  reopenClosedByOlderImage,
  retireUnsent,
} from "./attached-outbox-rows.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";
import { channelGuestsNow, sessionSlackPlace } from "./session-slack-place.ts";
import { stoppedInEarlierTurn } from "./stopped-thread-posts.ts";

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

type AttachedThread = NonNullable<Awaited<ReturnType<typeof attachedThread>>>;

/**
 * The thread a session is attached to, and its requester's Slack account
 * there. None for a session attached to no thread, one whose requester has
 * no account linked to the thread's team any more, or whose install was
 * revoked.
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
      requesterSlackUserId: linkedAccounts.externalUserId,
      /** What the requester alone reads is in their own language. */
      requesterLocale: users.locale,
      postMode: p.postMode,
      unmarkedAttemptId: p.unmarkedAttemptId,
      attachedAt: p.createdAt,
      /** What everyone in the thread reads. */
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
    .innerJoin(
      linkedAccounts,
      and(
        eq(linkedAccounts.workspaceId, p.workspaceId),
        eq(linkedAccounts.userId, p.requesterUserId),
        eq(linkedAccounts.provider, "slack"),
        eq(linkedAccounts.externalTenant, slackInstallations.teamId),
        eq(linkedAccounts.status, "active"),
      ),
    )
    .where(
      and(eq(p.sessionId, sessionId), ne(slackInstallations.status, "revoked")),
    )
    .limit(1);
  return row;
}

/** How the session posts now, by the one function that decides it. */
async function postModeNow(
  db: Database,
  to: Pick<
    AttachedThread,
    "workspaceId" | "installationId" | "channelId" | "postMode"
  >,
): Promise<ThreadPostMode> {
  return personalPostMode({
    chosen: to.postMode,
    reviewAll: await createPostgresPersonalMcpReviewSetting(db).reviewAll(
      to.workspaceId,
    ),
    guests: await channelGuestsNow(db, to),
  });
}

/**
 * What the post is of: the messages its turn was asked with, so one deleted
 * in Slack takes the post with it, and whose account of which servers it was
 * made with.
 */
async function madeOf(
  tx: Database,
  to: AttachedThread,
  at: { sessionId: string; turnId: string | null },
) {
  const [turn] =
    at.turnId === null
      ? []
      : await tx
          .select({ sources: turns.sources })
          .from(turns)
          .where(
            and(
              eq(turns.sessionId, at.sessionId),
              eq(turns.sequence, Number(at.turnId)),
            ),
          );
  const servers = await ownAccountServersOf(tx, {
    id: at.sessionId,
    ownerId: to.ownerId,
    since: to.attachedAt,
  });
  return {
    sources: (turn?.sources ?? null) as StoredSourceSet | null,
    foot:
      servers.length === 0
        ? {}
        : {
            foot: {
              text: slackAccountUsedLine(to.locale ?? DEFAULT_USER_LOCALE, {
                slackUserId: to.requesterSlackUserId,
                servers,
              }),
            },
          },
  };
}

/**
 * What became of the same text posted before; null when it was not, and
 * `not_sent` when it surely never got to Slack.
 */
async function postedBefore(
  tx: Database,
  dedupeKey: string,
): Promise<ThreadPostOutcome | "not_sent" | null> {
  const [earlier] = await tx
    .select({
      status: slackOutbox.status,
      taken: sql<boolean>`${mayBeInSlack(sql.raw('"slack_outbox"'))}`,
    })
    .from(slackOutbox)
    .where(eq(slackOutbox.dedupeKey, dedupeKey));
  if (earlier?.taken) return "unsure";
  switch (earlier?.status) {
    case undefined:
      return null;
    case "failed":
      if ((await reopenClosedByOlderImage(tx, dedupeKey)) === 0) {
        return "not_sent";
      }
      await wakeSlack(tx, "outbox");
      return "posted";
    case "voided_by_delete":
      return "undelivered";
    default:
      return "duplicate";
  }
}

/**
 * Whether the session's requester approved this very text, which uses the
 * approval up. One kept for later calls approves none of them: each post is
 * read before it goes.
 */
async function requesterApproved(
  tx: Database,
  to: AttachedThread,
  call: { sessionId: string; attemptId: string; text: string },
): Promise<boolean> {
  const inputHash = approvalInputHash(THREAD_POST_REQUEST_TOOL, {
    text: call.text,
  });
  const approval = await spendCallApproval(tx, {
    sessionId: call.sessionId,
    attemptId: call.attemptId,
    tool: THREAD_POST_REQUEST_TOOL,
    inputHash,
    // A text a card would mask or alter was refused before this.
    shownHash: inputHash,
    askedInAuto: true,
  });
  if (approval.kind !== "spent") return false;
  const giver = authorizationSubjectSchema.safeParse(approval.allow.subject);
  if (!giver.success) return false;
  const { actor_user_id, principal } = giver.data;
  const userId =
    actor_user_id ?? (principal?.kind === "user" ? principal.id : null);
  return userId === to.requesterUserId;
}

/**
 * The one line a held-back post leaves its requester, to them alone in the
 * thread and once for the attempt's turn. Nothing of the text is in it.
 */
async function tellRequesterUnreviewed(
  tx: Database,
  to: AttachedThread,
  held: { sessionId: string; attemptId: string; turnId: string | null },
): Promise<void> {
  const locale = to.requesterLocale ?? DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: to.workspaceId,
      agentId: to.agentId,
      slackAppId: to.slackAppId,
      installationId: to.installationId,
      ...surfaceOutboxSaid({
        kind: "notice",
        body: {
          tells: "account.changed",
          text: slackOwnAccountText(locale, "changed"),
          locale,
        },
      }),
      channelId: to.channelId,
      threadTs: to.threadTs,
      slackUserId: to.requesterSlackUserId,
      sessionId: held.sessionId,
      sessionLinkId: null,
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
        const refuse = (reason: string, message: string) =>
          insertRequestReceipt(tx, {
            ...receipt,
            id: refusalId([attemptId, turnId, reason]),
            status: "failed",
            result: { ...result, reason },
            error: { code: "FORBIDDEN", message },
          }).onConflictDoNothing();
        // Read here, in the post's own transaction: a channel another
        // organization came to share since the request takes no post.
        const place = await sessionSlackPlace(tx, { ...to, sessionId });
        if (place !== "internal") {
          const refused = place === "external" ? "external" : "unconfirmed";
          await refuse(
            `thread_place_${refused}`,
            refused === "external"
              ? "The thread's channel is shared with another organization"
              : "Slack did not confirm that the thread's channel is not shared with another organization",
          );
          return refused;
        }
        const mode = await postModeNow(tx, to);
        // The way the session posts, worked out again at every call. The
        // attempt's engine listed the tool unmarked and keeps that entry, so
        // nobody was asked about this call: once the session posts after
        // review, it posts nothing, whatever the turn or the text.
        if (to.unmarkedAttemptId === attemptId && mode === "review") {
          await refuse(
            "post_unreviewed",
            "The session's posts wait for its requester's review, and nobody was asked about this call",
          );
          await tellRequesterUnreviewed(tx, to, {
            sessionId,
            attemptId,
            turnId,
          });
          return "unreviewed";
        }
        // What a person is shown of a call is this redacted copy: with a part
        // of it hidden, nobody can read all that would be posted.
        if (input.hidden || maskForReader(input.text) !== input.text) {
          await refuse(
            "post_masked",
            "Part of the text is hidden from the people it is shown to",
          );
          return "masked";
        }
        if (holdsUnseen(input.text)) {
          await refuse(
            "post_unseen",
            "The text holds characters that people cannot see or that change its reading order",
          );
          return "unseen";
        }
        const dedupeKey = threadPostDedupeKey({ ...to, ...input });
        const before = await postedBefore(tx, dedupeKey);
        if (before !== null && before !== "not_sent") return before;
        const reviewed = await requesterApproved(tx, to, input);
        // One that never got to Slack goes again only on a new approval, as
        // a row of its own; one an emergency stop ended, where posts need no
        // approval, also from a later turn, whose person can have asked.
        if (before === "not_sent") {
          if (
            !reviewed &&
            (mode === "review" ||
              !(await stoppedInEarlierTurn(tx, dedupeKey, turnId)))
          ) {
            return "undelivered";
          }
          await retireUnsent(tx, dedupeKey);
        }
        if (mode === "review" && !reviewed) {
          await refuse(
            "post_unapproved",
            "The session's posts wait for its requester's review, and no approval of this text is left to use",
          );
          return "unapproved";
        }
        const made = await madeOf(tx, to, { sessionId, turnId });
        const [row] = await tx
          .insert(slackOutbox)
          .values({
            id: randomUUID(),
            workspaceId: to.workspaceId,
            agentId: to.agentId,
            slackAppId: to.slackAppId,
            installationId: to.installationId,
            ...surfaceOutboxSaid({
              kind: "thread_post",
              body: {
                text: input.text,
                ...made.foot,
                ...(to.locale === null ? {} : { locale: to.locale }),
                // Nobody read it first: a guest who comes in before it is
                // sent stops it.
                ...(reviewed ? {} : { members_only: true as const }),
              },
            }),
            channelId: to.channelId,
            threadTs: to.threadTs,
            slackUserId: null,
            sessionId,
            // The session has no link: the thread is its attachment's.
            sessionLinkId: null,
            sources: made.sources,
            sourcesTurn: turnId === null ? null : Number(turnId),
            dedupeKey,
          })
          .onConflictDoNothing({ target: slackOutbox.dedupeKey })
          .returning({ id: slackOutbox.id });
        // Another call queued it meanwhile.
        if (!row) return "duplicate";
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
