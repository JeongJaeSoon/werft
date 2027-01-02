import { createHash, randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  parseRequestId,
  slackAccountUsedLine,
  slackOwnAccountText,
  WERFT_MCP_SERVER,
} from "@werft-ai/contracts";
import {
  type ChannelMemberQuestion,
  type StoredSourceSet,
  surfaceOutboxSaid,
  THREAD_POST_REQUEST_TOOL,
  THREAD_POST_TOOL,
  type ThreadPostOutcome,
  type ThreadPostStore,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { holdsUnseen, maskForReader } from "@werft-ai/system";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  sessionPosts,
  slackApps,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
  threadPersonalSessions,
  turns,
  users,
} from "../schema.ts";
import {
  allowGiverOf,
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
import {
  type SessionSlackPlace,
  sessionSlackPlace,
} from "./session-slack-place.ts";
import {
  ownWorkOf,
  POST_HELD_BACK,
  privateChannelsReading,
  readersOf,
} from "./web-own-account.ts";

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

/**
 * Whose place in a channel a post of `row`'s session takes: the session's
 * requester, who had it posted. Null for a channel known to be public, where
 * anyone may have read and written.
 */
export async function threadPosterToAsk(
  db: Database,
  row: { sessionId: string | null; agentId: string; channelId: string },
): Promise<ChannelMemberQuestion | null | "no_session"> {
  if (row.sessionId === null) return "no_session";
  const p = threadPersonalSessions;
  const [found] = await db
    .select({
      workspaceId: p.workspaceId,
      userId: p.requesterUserId,
      kind: surfaceBindings.surfaceKind,
    })
    .from(p)
    .leftJoin(
      surfaceBindings,
      and(
        eq(surfaceBindings.agentId, p.agentId),
        eq(surfaceBindings.externalSurfaceId, p.channelId),
        isNull(surfaceBindings.revokedAt),
      ),
    )
    .where(eq(p.sessionId, row.sessionId))
    .limit(1);
  if (found === undefined) return "no_session";
  if (found.kind === "public_channel") return null;
  const { workspaceId, userId } = found;
  return {
    workspaceId,
    agentId: row.agentId,
    channelId: row.channelId,
    userId,
  };
}

type OwnWork = NonNullable<Awaited<ReturnType<typeof ownWorkOf>>>;

/**
 * Where the session's posts go now: its thread, the session it does work of
 * the web for, or both; null for nowhere.
 */
async function placesOf(db: Database, sessionId: string) {
  const attached = await attachedThread(db, sessionId);
  const web = await ownWorkOf(db, sessionId);
  if (web !== null && web.reaches === null) return null;
  const thread = web?.reaches?.thread === false ? undefined : attached;
  const to = thread ?? web;
  return to && { thread, web, to };
}

/** Who reads what the session posts, in the thread and on the web: the widest. */
async function readBy(
  db: Database,
  sessionId: string,
  thread: AttachedThread | undefined,
  web: OwnWork | null,
): Promise<SessionSlackPlace> {
  const places = [
    thread && (await sessionSlackPlace(db, { ...thread, sessionId })),
    web && ((await readersOf(db, web.ofSessionId))?.place ?? "unconfirmed"),
  ];
  return (
    (["external", "unconfirmed", "stale"] as const).find((place) =>
      places.includes(place),
    ) ?? "internal"
  );
}

/**
 * What the post is of: the messages its turn was asked with, so one deleted
 * in Slack takes the post with it, and whose account of which servers it was
 * made with.
 */
async function madeOf(
  tx: Database,
  to: AttachedThread,
  servers: string[],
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
  const used = (named: { servers?: string[] }) =>
    slackAccountUsedLine(to.locale ?? DEFAULT_USER_LOCALE, {
      slackUserId: to.requesterSlackUserId,
      ...named,
    });
  return {
    sources: (turn?.sources ?? null) as StoredSourceSet | null,
    foot:
      servers.length === 0
        ? {}
        : { foot: { text: used({}), for_members: used({ servers }) } },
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

/** `postedBefore` of a session that posts on the web alone. */
async function postedOnWeb(
  tx: Database,
  post: { sessionId: string; text: string },
): Promise<"duplicate" | null> {
  const [earlier] = await tx
    .select({ id: sessionPosts.id })
    .from(sessionPosts)
    .where(
      and(
        eq(sessionPosts.fromSessionId, post.sessionId),
        eq(sessionPosts.textHash, sha256(post.text)),
      ),
    );
  return earlier === undefined ? null : "duplicate";
}

/**
 * Whether the session's requester approved this very text, which uses the
 * approval up. One kept for later calls approves none of them: each post is
 * read before it goes.
 */
async function requesterApproved(
  tx: Database,
  to: { requesterUserId: string },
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
  const giver = allowGiverOf(approval.allow.subject);
  return giver !== null && giver === to.requesterUserId;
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

/** Asks Slack itself, and no kept list, whether someone is in a channel. */
type MembershipNow = (
  question: ChannelMemberQuestion,
) => Promise<"member" | "not_member" | "unconfirmed">;

/**
 * Asks whether the post's person is in each private channel whose people read
 * the web session it goes to. What comes back says it of the channels found
 * then: of one found since, nothing is known.
 */
async function posterInChannels(
  db: Database,
  membershipNow: MembershipNow,
  web: OwnWork | null,
): Promise<(tx: Database, to: OwnWork) => ReturnType<MembershipNow>> {
  const keyOf = (at: { agentId: string; channelId: string }, user: string) =>
    JSON.stringify([at.agentId, at.channelId, user]);
  const answers = new Map<string, Awaited<ReturnType<MembershipNow>>>();
  if (web !== null) {
    const { workspaceId, requesterUserId: userId } = web;
    const channels = await privateChannelsReading(db, web.ofSessionId);
    await Promise.all(
      (channels ?? []).map(async (channel) => {
        answers.set(
          keyOf(channel, userId),
          await membershipNow({ ...channel, workspaceId, userId }),
        );
      }),
    );
  }
  return async (tx, to) => {
    const now = await privateChannelsReading(tx, to.ofSessionId);
    if (now === null) return "unconfirmed";
    const said = now.map((channel) =>
      answers.get(keyOf(channel, to.requesterUserId)),
    );
    if (said.includes("not_member")) return "not_member";
    return said.every((one) => one === "member") ? "member" : "unconfirmed";
  };
}

/**
 * The posts of attached personal sessions; pass a transaction to share it.
 * With nobody to ask who is in a channel, nothing is posted where a private
 * channel's people read it on the web.
 */
export function createPostgresThreadPostStore(
  db: Database,
  membershipNow: MembershipNow = async () => "unconfirmed",
): ThreadPostStore {
  return {
    async target(sessionId) {
      const places = await placesOf(db, sessionId);
      if (places === null) return null;
      const { thread, web, to } = places;
      return {
        workspaceId: to.workspaceId,
        agentId: to.agentId,
        channelId: thread?.channelId ?? null,
        onWeb: web !== null,
        place: await readBy(db, sessionId, thread, web),
      };
    },

    async post(input) {
      const { sessionId, attemptId } = input;
      // Before the transaction: Slack is asked with nothing held.
      const posterIn = await posterInChannels(
        db,
        membershipNow,
        (await placesOf(db, sessionId))?.web ?? null,
      );
      const outcome = await db.transaction(async (tx) => {
        // The session and attempt rows first, in a fence's order: a call of
        // an attempt that lost the session posts nothing.
        if (await holdAttemptFence(tx, { sessionId, attemptId })) {
          return "fenced";
        }
        const places = await placesOf(tx, sessionId);
        if (places === null) return "not_attached";
        const { thread, web, to } = places;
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
        // Who posted and where; never the text, which an owner
        // reading receipts is not shown.
        const result = {
          attempt_id: attemptId,
          server_id: WERFT_MCP_SERVER,
          tool: THREAD_POST_TOOL,
          posted_by: to.requesterUserId,
          ...(thread && {
            channel_id: thread.channelId,
            thread_ts: thread.threadTs,
          }),
          ...(web && { to_session_id: web.ofSessionId }),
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
        const place = await readBy(tx, sessionId, thread, web);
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
        // A release that let posts go unread listed the tool to this
        // attempt's engine unmarked, and the engine keeps that entry: nobody
        // was asked about this call.
        if (thread?.unmarkedAttemptId === attemptId) {
          await refuse(
            "post_unreviewed",
            "The session's posts wait for its requester's review, and nobody was asked about this call",
          );
          await tellRequesterUnreviewed(tx, thread, {
            sessionId,
            attemptId,
            turnId,
          });
          return "unreviewed";
        }
        // What a person is shown of a call is this redacted copy: with a part
        // of it hidden, nobody can read all that would be posted.
        if (maskForReader(input.text) !== input.text) {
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
        const dedupeKey =
          thread && threadPostDedupeKey({ ...thread, ...input });
        const before =
          dedupeKey === undefined
            ? await postedOnWeb(tx, { sessionId, text: input.text })
            : await postedBefore(tx, dedupeKey);
        if (before !== null && before !== "not_sent") return before;
        const poster = web === null ? "member" : await posterIn(tx, web);
        if (poster !== "member") {
          const held =
            poster === "not_member" ? "not_in_channel" : "channel_unconfirmed";
          await refuse(
            POST_HELD_BACK[held],
            held === "not_in_channel"
              ? "The session's requester is not in the private channel whose people read the post"
              : "Slack did not confirm that the session's requester is in the private channel whose people read the post",
          );
          return held;
        }
        const reviewed = await requesterApproved(tx, to, input);
        // One that never got to Slack goes again only on a new approval, as
        // a row of its own.
        if (dedupeKey !== undefined && before === "not_sent") {
          if (!reviewed) return "undelivered";
          await retireUnsent(tx, dedupeKey);
        }
        // Whatever the person chose before, and whoever reads the channel.
        if (!reviewed) {
          await refuse(
            "post_unapproved",
            "The session's posts wait for its requester's review, and no approval of this text is left to use",
          );
          return "unapproved";
        }
        const servers = await ownAccountServersOf(tx, {
          id: sessionId,
          ownerId: to.ownerId,
          since: to.attachedAt,
        });
        let queued: string | null = null;
        if (thread !== undefined && dedupeKey !== undefined) {
          const made = await madeOf(tx, thread, servers, { sessionId, turnId });
          const [row] = await tx
            .insert(slackOutbox)
            .values({
              id: randomUUID(),
              workspaceId: thread.workspaceId,
              agentId: thread.agentId,
              slackAppId: thread.slackAppId,
              installationId: thread.installationId,
              ...surfaceOutboxSaid({
                kind: "thread_post",
                body: {
                  text: input.text,
                  ...made.foot,
                  ...(thread.locale === null ? {} : { locale: thread.locale }),
                },
              }),
              channelId: thread.channelId,
              threadTs: thread.threadTs,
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
          queued = row.id;
        }
        if (web !== null) {
          const under = {
            askId: web.askId,
            turnSequence: web.turn,
            servers,
            awaitsSlackPost: queued,
          };
          // One is there already when Slack did not take it before.
          await tx
            .insert(sessionPosts)
            .values({
              id: randomUUID(),
              sessionId: web.ofSessionId,
              fromSessionId: sessionId,
              requesterUserId: web.requesterUserId,
              text: input.text,
              textHash: sha256(input.text),
              ...under,
            })
            .onConflictDoUpdate({
              target: [sessionPosts.fromSessionId, sessionPosts.textHash],
              set: under,
            });
        }
        await insertRequestReceipt(tx, {
          ...receipt,
          id: randomUUID(),
          status: "accepted",
          result,
        });
        if (queued !== null) await wakeSlack(tx, "outbox");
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
