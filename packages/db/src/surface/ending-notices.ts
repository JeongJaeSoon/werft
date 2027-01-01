import { randomUUID } from "node:crypto";
import { DEFAULT_USER_LOCALE } from "@werft-ai/contracts";
import {
  APPROVAL_WAIT_DEDUPE_PREFIX,
  surfaceOutboxSaid,
  waitsAtSaveDedupeKey,
  waitsAtSaveNoticeText,
} from "@werft-ai/platform";
import { eq, sql } from "drizzle-orm";
import { userLocale } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { slackApps, slackInstallations, slackOutbox } from "../schema.ts";
import {
  type AtSaveNotice,
  type EndingMessages,
  type EndingNotice,
  type EndingNoticeOf,
  fromToldSession,
  type SessionEndingParts,
} from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { linkDetached } from "./detached-threads.ts";
import { enqueueThreadNotice } from "./model-cut-notices.ts";
import { personNoticeBody } from "./person-notices.ts";
import { channelLeft, channelReadByMembersNow } from "./slack-channel-left.ts";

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
      ...surfaceOutboxSaid({
        kind: "approval_dm",
        body: {
          tells: notice.tells,
          ...(await personNoticeBody(
            tx,
            { workspaceId: notice.workspaceId, userId: notice.userId, locale },
            notice.said,
            notice.sessionId !== null,
          )),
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
      }),
      channelId: notice.subject.slackUserId,
      threadTs: "",
      slackUserId: null,
      sessionId: notice.sessionId,
      sessionLinkId: null,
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

/**
 * The expired request's line to the person: a direct message, a thread's, or
 * the thread's call that names them, unless a direct message took its place.
 */
const expiredLineOf = ({
  sessionId,
  turnId,
  userId,
}: Omit<EndingNoticeOf, "receiptId">) => {
  const stage = sql`${APPROVAL_WAIT_DEDUPE_PREFIX} || ${turnId} || ':expired:'`;
  const key = sql`${stage} || ${userId}`;
  return sql`SELECT 1 FROM slack_outbox o
    WHERE o.session_id = ${sessionId}
      AND (o.dedupe_key = ${key} OR starts_with(o.dedupe_key, ${key} || ':')
        OR (starts_with(o.dedupe_key, ${stage})
          AND o.body #> '{calls,people}' @> jsonb_build_array(jsonb_build_object('user_id', ${userId}::text))
          AND NOT EXISTS (SELECT 1 FROM slack_outbox d WHERE d.dedupe_key = ${key})))`;
};

/**
 * What the thread of a session's link may be told: whether the session's
 * answers go there now, and whether its members alone read it, so that a line
 * there may name a repository.
 */
async function threadTakes(
  tx: Database,
  linkId: string,
): Promise<{ answers: boolean; inside: boolean }> {
  const inside = channelReadByMembersNow(
    sql`l.installation_id`,
    sql`l.channel_id`,
  );
  const [place] = rowsOf<{ answers: boolean; inside: boolean }>(
    await tx.execute(sql`
      SELECT p.inside, NOT p.kept AND (p.inside OR NOT p.told) AS answers
      FROM (
        SELECT (l.channel_id LIKE 'D%' OR ${inside}) AS inside,
          (${linkDetached()} OR ${channelLeft(sql`l.installation_id`, sql`l.channel_id`)}) AS kept,
          EXISTS (SELECT 1 ${fromToldSession("l")}) AS told
        FROM session_links l WHERE l.id = ${linkId}::uuid) p`),
  );
  return place ?? { answers: false, inside: false };
}

/** The session's own thread hears that it waits at its last save, or nobody. */
async function tellAtSave(
  tx: Database,
  { endingId, sessionId, savedAt, work }: AtSaveNotice,
): Promise<boolean> {
  const link = await sessionNoticeThread(tx, sessionId, "through_mute");
  if (!link) return false;
  const { answers, inside } = await threadTakes(tx, link.id);
  if (!answers) return false;
  await enqueueThreadNotice(tx, sessionId, {
    throughMute: true,
    tells: "save.waits",
    text: (locale) =>
      waitsAtSaveNoticeText(locale, { savedAt, work, named: inside }),
    // Where the text links none of them, nor does the row name them.
    links: inside
      ? work.flatMap((item) =>
          item.kind === "push" && item.url !== null ? [item.url] : [],
        )
      : [],
    dedupeKey: (_workspaceId, linkId) => waitsAtSaveDedupeKey(endingId, linkId),
  });
  return true;
}

export const slackEndingNotices: Pick<
  SessionEndingParts,
  "endingDm" | "tellAtSave"
> &
  EndingMessages = {
  endingDm: enqueueEndingDm,
  tellAtSave,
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
