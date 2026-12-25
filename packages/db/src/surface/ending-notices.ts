import { randomUUID } from "node:crypto";
import { CHECK_ON_GITHUB, DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import { APPROVAL_WAIT_DEDUPE_PREFIX } from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { userLocale } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox } from "../schema.ts";
import type {
  EndingMessages,
  EndingNotice,
  EndingNoticeOf,
  SessionEndingParts,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";

/** A row's key; its fourth part names the person, as an approval wait's does. */
export const SESSION_ENDING_KEY_PREFIX = "session_ending:";

const dedupeKeyOf = (receiptId: string, userId: string) =>
  `${SESSION_ENDING_KEY_PREFIX}${receiptId}:told:${userId}`;

/**
 * The direct message to one person that work of a session they had asked for
 * is unconfirmed, once per ending and person. An `approval_dm` row, which the
 * sender judges its person again for before it goes. In the caller's
 * transaction.
 */
async function enqueueEndingDm(
  tx: Database,
  notice: EndingNotice,
): Promise<"enqueued" | "duplicate" | "no_app"> {
  const [app] = await tx
    .select({ slackAppId: slackApps.id })
    .from(slackInstallations)
    .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
    .where(eq(slackInstallations.id, notice.subject.installationId))
    .limit(1);
  if (!app) return "no_app";
  const locale = (await userLocale(tx, notice.userId)) ?? DEFAULT_USER_LOCALE;
  const [row] = await tx
    .insert(slackOutbox)
    .values({
      id: randomUUID(),
      workspaceId: notice.workspaceId,
      agentId: notice.agentId,
      slackAppId: app.slackAppId,
      installationId: notice.subject.installationId,
      kind: "approval_dm",
      channelId: notice.subject.slackUserId,
      threadTs: "",
      slackUserId: null,
      sessionId: notice.sessionId,
      sessionLinkId: null,
      body: {
        text: [
          notice.text(locale),
          ...notice.urls.map((url) => `${CHECK_ON_GITHUB[locale]}: ${url}`),
        ].join("\n"),
        locale,
        approver_as: notice.as,
        ...(notice.memberOf === undefined
          ? {}
          : {
              member_of: {
                user_id: notice.userId,
                channels: notice.memberOf.map((channel) => ({
                  agent_id: channel.agentId,
                  channel_id: channel.channelId,
                })),
              },
            }),
      },
      dedupeKey: dedupeKeyOf(notice.receiptId, notice.userId),
    })
    .onConflictDoNothing({ target: slackOutbox.dedupeKey })
    .returning({ id: slackOutbox.id });
  if (!row) return "duplicate";
  await wakeSlack(tx, "outbox");
  return "enqueued";
}

const endingDmOf = ({ receiptId, userId }: EndingNoticeOf) =>
  sql`SELECT 1 FROM slack_outbox o
    WHERE o.dedupe_key = ${SESSION_ENDING_KEY_PREFIX} || ${receiptId} || ':told:' || ${userId}`;

/** The expired request's line to the person: a direct message, or a thread's. */
const expiredLineOf = ({
  sessionId,
  turnId,
  userId,
}: Omit<EndingNoticeOf, "receiptId">) => {
  const key = sql`${APPROVAL_WAIT_DEDUPE_PREFIX} || ${turnId} || ':expired:' || ${userId}`;
  return sql`SELECT 1 FROM slack_outbox o
    WHERE o.session_id = ${sessionId}
      AND (o.dedupe_key = ${key} OR starts_with(o.dedupe_key, ${key} || ':'))`;
};

export const slackEndingNotices: Pick<SessionEndingParts, "endingDm"> &
  EndingMessages = {
  endingDm: enqueueEndingDm,
  // A line beside a direct message was for the others in its thread.
  messageFailed: (of) => sql`(EXISTS (${endingDmOf(of)} AND o.status = 'failed')
    OR (EXISTS (${expiredLineOf(of)} AND o.status = 'failed')
      AND NOT EXISTS (${endingDmOf(of)})))`,
  readsExpiredLine: (of, sees) => sql`(EXISTS (${expiredLineOf(of)}
      AND o.status <> 'failed' AND o.kind = 'approval_dm')
    OR (EXISTS (${expiredLineOf(of)}
      AND o.status <> 'failed' AND o.kind <> 'approval_dm'
      AND EXISTS (SELECT 1 FROM slack_installations i
        JOIN linked_accounts la ON la.external_tenant = i.team_id
        WHERE i.id = o.installation_id AND la.workspace_id = o.workspace_id
          AND la.user_id = ${of.userId} AND la.provider = 'slack'
          AND la.status = 'active')) AND ${sees}))`,
};
