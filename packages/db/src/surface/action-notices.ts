import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  githubActionFailedEventDataSchema,
  type SlackNoticeMessage,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ActionNotice,
  actionFailureOf,
  actionNoticeDedupeKey,
  actionNoticeText,
  type CallerLimitDimension,
  intentNoticeDedupeKey,
} from "@werft-ai/platform";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { repositoryName } from "../action/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import {
  linkedAccounts,
  pushIntents,
  sessionLinks,
  slackApps,
  slackInstallations,
  slackOutbox,
  users,
} from "../schema.ts";
import {
  expression,
  recordEvent,
  sessionAdmission,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { reportsTurns } from "./link-posting.ts";
import { sessionNoticeLocale } from "./notice-locale.ts";

/**
 * Tells a push or pull request result in the caller's transaction, which
 * holds the session row FOR UPDATE, so the state change and its notice commit
 * together or not at all. The thread is the session's primary live Slack
 * link; a session with none (started from the web or the API) gets no
 * `action_notice` row. A failure is an event of the session as well, which
 * its conversation in the console shows. The dedupe key
 * `action:<push request id>:<result>` makes a repeat in the thread a no-op.
 *
 * The language is the one of whoever started the session, the thread's own
 * rule. The text is built from platform-made values only (see
 * `ActionNotice`), so nothing an agent or a forge wrote is stored.
 */
export async function enqueueActionNotice(
  tx: Database,
  input: { sessionId: string; pushRequestId: string; notice: ActionNotice },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  return enqueueNotice(tx, {
    sessionId: input.sessionId,
    notice: input.notice,
    dedupeKey: actionNoticeDedupeKey(input.pushRequestId, input.notice.result),
  });
}

/**
 * Tells the thread about each push intent that ended (`failed` or
 * `cancelled`) before it became a push request, in the caller's transaction.
 * Every writer that ends an intent calls this with the ids it ended; ids
 * that are not ended, or already told, write nothing.
 */
export async function enqueueEndedIntentNotices(
  tx: Database,
  intentIds: readonly string[],
): Promise<void> {
  if (intentIds.length === 0) return;
  const ended = await tx
    .select({
      id: pushIntents.id,
      sessionId: pushIntents.sessionId,
      repositoryId: pushIntents.repositoryId,
      targetBranch: pushIntents.targetBranch,
      refusalCode: pushIntents.refusalCode,
    })
    .from(pushIntents)
    .where(
      and(
        inArray(pushIntents.id, [...intentIds]),
        inArray(pushIntents.status, ["failed", "cancelled"]),
      ),
    );
  for (const intent of ended) {
    await enqueueNotice(tx, {
      sessionId: intent.sessionId,
      notice: {
        result: "push_cancelled",
        repository: intent.repositoryId,
        branch: intent.targetBranch,
        ...(intent.refusalCode === null ? {} : { reason: intent.refusalCode }),
      },
      dedupeKey: intentNoticeDedupeKey(intent.id),
    });
  }
}

/** The key of the line telling a thread that no one may answer a request. */
export const noApproverNoticeDedupeKey = (linkId: string, requestId: string) =>
  `no_approver:${linkId}:${requestId}`;

/**
 * Tells the session's thread, in the caller's transaction, that a request
 * was refused because no one may answer it where it was asked. The caller
 * gives the words and their language; a repeat writes nothing.
 */
export async function enqueueNoApproverNotice(
  tx: Database,
  input: {
    sessionId: string;
    requestId: string;
    text: string;
    locale: UserLocale;
  },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  const link = await sessionNoticeThread(tx, input.sessionId, "through_mute");
  if (!link) return "no_thread";
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      body: { text: input.text, locale: input.locale },
      dedupeKey: noApproverNoticeDedupeKey(link.id, input.requestId),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

/**
 * The thread a session's notices go to: its primary live Slack link that
 * still reports turns, the oldest if there are several; undefined for a
 * session with none (started from the web or the API, or its thread muted,
 * silent or closed). The language is the one of whoever started the session.
 * Share-locked against closeFinishedLinks: a closed link takes no new row.
 * `through_mute` is for a line `!mute` does not keep back (mutedWorkTakes).
 * `any` is for the one line that tells a session it is about to be deleted:
 * its open primary link, else the one closed last, muted or silent too, as
 * long as it is not revoked.
 */
export async function sessionNoticeThread(
  tx: Database,
  sessionId: string,
  which: "reporting" | "through_mute" | "any" = "reporting",
) {
  const [link] = await tx
    .select({
      id: sessionLinks.id,
      workspaceId: sessionLinks.workspaceId,
      agentId: sessionLinks.agentId,
      slackAppId: slackApps.id,
      installationId: sessionLinks.installationId,
      channelId: sessionLinks.channelId,
      threadTs: sessionLinks.threadId,
      muted: sessionLinks.muted,
      locale: sessionNoticeLocale(
        expression(sql`"session_links"."session_id"`),
        sql`${sessionLinks.createdBy}`,
      ),
    })
    .from(sessionLinks)
    .innerJoin(
      slackInstallations,
      eq(slackInstallations.id, sessionLinks.installationId),
    )
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(
      and(
        eq(sessionLinks.sessionId, sessionId),
        eq(sessionLinks.role, "primary"),
        isNull(sessionLinks.revokedAt),
        ...(which === "any"
          ? []
          : [
              which === "reporting" ? eq(sessionLinks.muted, false) : undefined,
              reportsTurns(sql.raw('"session_links"')),
              isNull(sessionLinks.closedAt),
            ]),
        ne(slackInstallations.status, "revoked"),
      ),
    )
    .orderBy(
      // An open link first; of the closed, the one closed last.
      sql`${sessionLinks.closedAt} DESC NULLS FIRST`,
      asc(sessionLinks.createdAt),
    )
    .limit(1)
    .for("share", { of: sessionLinks });
  return link;
}

/**
 * One result, told where people read the session: its Slack thread, and for a
 * failure its conversation in the console as well. A thread told before is
 * not told again; with no thread, that a result ends once is its writer's.
 */
async function enqueueNotice(
  tx: Database,
  input: { sessionId: string; notice: ActionNotice; dedupeKey: string },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  const notice = {
    ...input.notice,
    repository: await repositoryName(tx, input.notice.repository),
  };
  const told = await enqueueInThread(tx, { ...input, notice });
  const result = actionFailureOf(notice);
  if (told === "duplicate" || result === null) return told;
  await recordEvent(tx, {
    sessionId: input.sessionId,
    type: "system",
    payload: githubActionFailedEventDataSchema.parse({
      type: "system",
      subtype: "github_action_failed",
      result,
      repository: notice.repository,
      branch: notice.branch,
      reason: notice.reason ?? null,
    }),
    turnRowId: null,
    now: await dbNow(tx),
  });
  return told;
}

async function enqueueInThread(
  tx: Database,
  input: { sessionId: string; notice: ActionNotice; dedupeKey: string },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  // The thread heard that the session ended: how its last work came out is
  // on the closed session's screen.
  if ((await sessionAdmission(tx, input.sessionId)) === "closed") {
    return "no_thread";
  }
  const link = await sessionNoticeThread(tx, input.sessionId);
  if (!link) return "no_thread";
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "action_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      body: {
        text: actionNoticeText(link.locale, input.notice),
        ...(input.notice.url === undefined
          ? {}
          : {
              link_url: input.notice.url,
              link_to: "pull_request" as const,
            }),
        ...(link.locale === null ? {} : { locale: link.locale }),
      },
      dedupeKey: input.dedupeKey,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

// The lines an input refused for a caller limit gets in Slack, by dimension.
const CALLER_LIMITED_NOTICE: Record<CallerLimitDimension, SlackNoticeMessage> =
  {
    repository: "callerLimitedRepository",
    credential: "callerLimitedCredential",
    mcp_server: "callerLimitedMcpServer",
    tool: "callerLimitedTool",
  };

/**
 * Tells the person a caller limit held back a turn the platform would have
 * carried on for them, the way an input of theirs refused in Slack is told:
 * to them alone, in the session's thread, in their language, once per
 * `onceKey`. Only for a turn a linked Slack account asked for, in a session
 * with a thread (`sessionNoticeThread`); anyone else has the refusal on its
 * receipt and the audit record only. In the caller's transaction, so the
 * line commits with the refusal.
 */
export async function enqueueCallerLimitedNotice(
  tx: Database,
  input: {
    sessionId: string;
    /** The turn's `requester_auth`: a `slack_link` one names the account. */
    requesterAuth: unknown;
    dimension: CallerLimitDimension;
    onceKey: string;
  },
): Promise<"enqueued" | "duplicate" | "not_slack"> {
  const auth = input.requesterAuth as {
    method?: unknown;
    linked_account_id?: unknown;
  } | null;
  if (
    auth?.method !== "slack_link" ||
    typeof auth.linked_account_id !== "string"
  ) {
    return "not_slack";
  }
  // Told to the requester alone, so a muted thread too.
  const link = await sessionNoticeThread(tx, input.sessionId, "through_mute");
  if (!link) return "not_slack";
  const [reader] = await tx
    .select({
      slackUserId: linkedAccounts.externalUserId,
      locale: users.locale,
    })
    .from(linkedAccounts)
    .innerJoin(users, eq(users.id, linkedAccounts.userId))
    .where(
      and(
        eq(linkedAccounts.id, auth.linked_account_id),
        eq(linkedAccounts.workspaceId, link.workspaceId),
        ne(linkedAccounts.status, "revoked"),
      ),
    )
    .limit(1);
  if (!reader) return "not_slack";
  const locale = reader.locale ?? DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: reader.slackUserId,
      sessionId: null,
      sessionLinkId: null,
      body: {
        text: slackNoticeText(locale, {
          message: CALLER_LIMITED_NOTICE[input.dimension],
        }),
        locale,
      },
      dedupeKey: `notice:caller_limited:${input.onceKey}`,
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}
