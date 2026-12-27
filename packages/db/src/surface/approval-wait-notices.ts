import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE, type UserId } from "@werft-ai/contracts";
import {
  approvalStageKeyPrefix,
  approvalWaitDedupeKey,
  type SurfaceOutboxBody,
  surfaceOutboxSaid,
} from "@werft-ai/platform";
import { and, eq, type SQL, sql } from "drizzle-orm";
import { approvalDmRecipientHolds } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox } from "../schema.ts";
import {
  type ApprovalWaitNotice,
  type ApprovalWaitNotices,
  parkedGroupWaits,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sessionNoticeThread } from "./action-notices.ts";

/**
 * An approval wait's row (approvalWaitDedupeKey) goes while its group still
 * waits: a parked request of the turn unanswered, and the session paused by
 * the platform on it, not by a person. The expiry's line is written once the
 * group waits no more, so it goes regardless. A direct message also needs its
 * person still the agent's admin (or, told as the requester, still a member)
 * with the Slack account it goes to still linked; whether they are in the
 * private channels of the work (`member_of`) the sender asks Slack before it
 * goes. The same rule takes a sent call down once it no longer holds.
 */
export const approvalWaits = (db: Database, row: SQL) => sql`(
  ${row}.dedupe_key ~ '^approval_wait:[0-9]+:[a-z0-9_]+:[0-9a-f-]{36}(:|$)'
  AND (split_part(${row}.dedupe_key, ':', 3) = 'expired' OR ${parkedGroupWaits(
    sql`${row}.session_id`,
    sql`split_part(${row}.dedupe_key, ':', 2)::bigint`,
  )})
  AND (${row}.kind <> 'approval_dm' OR ${approvalDmRecipientHolds(db, row)})
)`;

/**
 * Whether a row of the group's stage was written already, to anyone and
 * anywhere: a stage is told once, however its thread changes after.
 */
export async function approvalStageTold(
  tx: Database,
  at: Omit<ApprovalWaitNotice, "said">,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(
      and(
        eq(slackOutbox.sessionId, at.sessionId),
        sql`starts_with(${slackOutbox.dedupeKey}, ${approvalStageKeyPrefix(at.turnRowId, at.stage)})`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

// A line of the session's thread, by who it is for; "no_thread" for a session
// with none to take it (started from the web or the API, or its thread muted
// or closed).
async function enqueueLine(
  tx: Database,
  input: ApprovalWaitNotice,
  to: { userId?: UserId; body?: Pick<SurfaceOutboxBody, "called" | "calls"> },
): Promise<"enqueued" | "duplicate" | "no_thread"> {
  const link = await sessionNoticeThread(tx, input.sessionId);
  if (!link) return "no_thread";
  const locale = link.locale ?? DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: { ...input.said(locale), locale, ...to.body },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        ...(to.userId === undefined ? {} : { userId: to.userId }),
        sessionLinkId: link.id,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

// The expiry's words stay: nothing after it takes them back.
const calledAt = (stage: ApprovalWaitNotice["stage"]) =>
  stage === "expired" ? {} : { called: true as const };

const channelRefs = (
  channels: readonly { agentId: string; channelId: string }[],
) =>
  channels.map((channel) => ({
    agent_id: channel.agentId,
    channel_id: channel.channelId,
  }));

/**
 * The line in the session's thread that its parked turn waits on its person,
 * once per group and stage. In the caller's transaction.
 */
export const enqueueApprovalWaitLine: ApprovalWaitNotices["line"] = (
  tx,
  input,
) => enqueueLine(tx, input, { userId: input.recipient.userId });

/**
 * The line in the session's thread that calls people to its parked turn, once
 * per group and stage. Who of them the channel has is read as it is sent. In
 * the caller's transaction.
 */
export const enqueueApprovalCall: ApprovalWaitNotices["call"] = (tx, input) =>
  enqueueLine(tx, input, {
    body: {
      ...calledAt(input.stage),
      calls: {
        people: input.people.map(({ userId, slackUserId, ...person }) => ({
          user_id: userId,
          slack_user_id: slackUserId,
          ...person,
        })),
        kept_to: channelRefs(input.keptTo),
      },
    },
  });

/**
 * The direct message to one approver that the turn waits on them, from the
 * agent's app in the Slack account linked to them (`subject`); once per
 * group, stage and person. In the caller's transaction.
 */
export async function enqueueApprovalWaitDm(
  tx: Database,
  input: Parameters<ApprovalWaitNotices["dm"]>[1],
): Promise<"enqueued" | "duplicate" | "no_app"> {
  const [app] = await tx
    .select({ slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, input.subject.installationId))
    .limit(1);
  if (!app) return "no_app";
  const { locale } = input;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      slackAppId: app.slackAppId,
      installationId: input.subject.installationId,
      ...surfaceOutboxSaid({
        kind: "approval_dm",
        body: {
          ...input.said(locale),
          locale,
          approver_as: input.recipient.as,
          ...calledAt(input.stage),
          ...(input.memberOf.length === 0
            ? {}
            : {
                member_of: {
                  user_id: input.recipient.userId,
                  channels: channelRefs(input.memberOf),
                },
              }),
        },
      }),
      channelId: input.subject.slackUserId,
      threadTs: "",
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: null,
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        userId: input.recipient.userId,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}
