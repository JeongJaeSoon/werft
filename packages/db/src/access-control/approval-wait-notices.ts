import { randomUUID } from "node:crypto";
import {
  type UserId,
  type UserLocale,
  DEFAULT_USER_LOCALE,
} from "@werft-ai/contracts";
import {
  type ApprovalReminderRecipient,
  type ApprovalReminderStage,
  approvalWaitDedupeKey,
} from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox, users } from "../schema.ts";
import { sessionNoticeThread } from "./action-notices.ts";

type ApprovalWaitRow = {
  sessionId: string;
  turnRowId: number;
  stage: ApprovalReminderStage;
  recipient: ApprovalReminderRecipient;
  /** The words in each language; the row takes its reader's. */
  text: (locale: UserLocale) => string;
};

/**
 * The line in the session's thread that its parked turn waits on approval,
 * once per group, stage, person and thread; "no_thread" for a session with
 * none to take it (started from the web or the API, or its thread muted or
 * closed). In the caller's transaction.
 */
export async function enqueueApprovalWaitLine(
  tx: Database,
  input: ApprovalWaitRow,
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
      kind: "failure_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: link.id,
      body: { text: input.text(locale), locale },
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        userId: input.recipient.userId,
        sessionLinkId: link.id,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  return row ? "enqueued" : "duplicate";
}

/**
 * The direct message to one approver that the turn waits on them, from the
 * agent's app in the Slack account linked to them (`subject`); once per
 * group, stage and person. In the caller's transaction.
 */
export async function enqueueApprovalWaitDm(
  tx: Database,
  input: ApprovalWaitRow & {
    workspaceId: string;
    agentId: string;
    subject: { installationId: string; slackUserId: string };
  },
): Promise<"enqueued" | "duplicate" | "no_app"> {
  const [app] = await tx
    .select({ slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, input.subject.installationId))
    .limit(1);
  if (!app) return "no_app";
  const locale = (await readerLocale(tx, input.recipient.userId)) ??
    DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      slackAppId: app.slackAppId,
      installationId: input.subject.installationId,
      kind: "approval_dm",
      channelId: input.subject.slackUserId,
      threadTs: "",
      slackUserId: null,
      sessionId: input.sessionId,
      sessionLinkId: null,
      body: {
        text: input.text(locale),
        locale,
        approver_as: input.recipient.as,
      },
      dedupeKey: approvalWaitDedupeKey({
        turnRowId: input.turnRowId,
        stage: input.stage,
        userId: input.recipient.userId,
      }),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  return row ? "enqueued" : "duplicate";
}

async function readerLocale(
  tx: Database,
  userId: UserId,
): Promise<UserLocale | null> {
  const [row] = await tx
    .select({ locale: users.locale })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return (row?.locale as UserLocale | null | undefined) ?? null;
}
