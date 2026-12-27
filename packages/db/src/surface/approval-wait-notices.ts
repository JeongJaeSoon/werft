import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import { approvalWaitDedupeKey, surfaceOutboxSaid } from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import {
  approvalDmRecipientHolds,
  userLocale,
} from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox } from "../schema.ts";
import {
  type ApprovalWaitNotice,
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
 * with the Slack account it goes to still linked. Whether they are in a
 * private channel was read when it was written, from the cached list; one
 * that list could not say carries the channels (`member_of`), and the
 * sender asks Slack before it goes.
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
 * The line in the session's thread that its parked turn waits on approval,
 * once per group, stage, person and thread; "no_thread" for a session with
 * none to take it (started from the web or the API, or its thread muted or
 * closed). In the caller's transaction.
 */
export async function enqueueApprovalWaitLine(
  tx: Database,
  input: ApprovalWaitNotice,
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
        body: { ...input.said(locale), locale },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        userId: input.recipient.userId,
        sessionLinkId: link.id,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

/**
 * The direct message to one approver that the turn waits on them, from the
 * agent's app in the Slack account linked to them (`subject`); once per
 * group, stage and person. In the caller's transaction.
 */
export async function enqueueApprovalWaitDm(
  tx: Database,
  input: ApprovalWaitNotice & {
    workspaceId: string;
    agentId: string;
    subject: { installationId: string; slackUserId: string };
    memberOf?: { agentId: string; channelId: string }[];
  },
): Promise<"enqueued" | "duplicate" | "no_app"> {
  const [app] = await tx
    .select({ slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, input.subject.installationId))
    .limit(1);
  if (!app) return "no_app";
  const locale =
    (await userLocale(tx, input.recipient.userId)) ?? DEFAULT_USER_LOCALE;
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
          ...(input.memberOf === undefined
            ? {}
            : {
                member_of: {
                  user_id: input.recipient.userId,
                  channels: input.memberOf.map((channel) => ({
                    agent_id: channel.agentId,
                    channel_id: channel.channelId,
                  })),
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
