import {
  DEFAULT_USER_LOCALE,
  slackNoticeSaid,
  slackNoticeText,
} from "@werft-ai/contracts";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";
import { tellItsThread } from "./follow-up-notices.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./mention-turn-retries.ts";
import { enqueueThreadNotice } from "./model-cut-notices.ts";
import { outdatesDraw } from "./slack-shared.ts";

type Message = "returnsUnconfirmed" | "returnsBudget";

const tellSession = (
  tx: Database,
  sessionId: string,
  message: Message,
  dedupeKey: (linkId: string) => string,
): Promise<unknown> =>
  enqueueThreadNotice(tx, sessionId, {
    throughMute: true,
    tells: message,
    text: (locale) =>
      slackNoticeText(locale ?? DEFAULT_USER_LOCALE, { message }),
    dedupeKey: (_workspaceId, linkId) => dedupeKey(linkId),
  });

// Under the retry line's prefix, so it is not read as the turn's own words.
const tellTopic = (
  tx: Database,
  topic: Parameters<typeof tellItsThread>[1],
  message: Message,
  key: string,
): Promise<void> =>
  tellItsThread(tx, topic, {
    message,
    dedupeKey: `${MENTION_RETRY_NOTICE_KEY_PREFIX}${key}`,
  });

/**
 * The one line a thread hears when what other agents wrote back was not
 * brought to it, as Slack never said who reads its channel.
 */
export const returnsUnconfirmedNotices = {
  tellSession: (tx: Database, sessionId: string): Promise<unknown> =>
    tellSession(
      tx,
      sessionId,
      "returnsUnconfirmed",
      (linkId) => `returns_unconfirmed:${linkId}`,
    ),
  tellTopic: (
    tx: Database,
    topic: Parameters<typeof tellItsThread>[1],
  ): Promise<void> =>
    tellTopic(
      tx,
      topic,
      "returnsUnconfirmed",
      `returns-unconfirmed:${topic.topicId}`,
    ),
};

const budgetTopicKey = (turnId: string) => `returns-budget:${turnId}`;

/** Has the budget line kept under `keys` say that it will not come after all. */
async function gaveUp(tx: Database, keys: SQL): Promise<void> {
  const o = slackOutbox;
  const rows = await tx
    .select({ id: o.id, body: o.body })
    .from(o)
    .where(
      and(
        sql`${o.dedupeKey} = ANY (ARRAY(${keys}))`,
        sql`${o.body} ->> 'tells' = 'returnsBudget'`,
        inArray(o.status, ["pending", "sending", "sent"]),
        sql`${o.settleState} IS DISTINCT FROM 'abandoned'`,
        // Not one taken down.
        sql`coalesce(${o.settleRendered}, 'said:') LIKE 'said:%'`,
      ),
    )
    .for("update");
  for (const { id, body } of rows) {
    await tx
      .update(o)
      .set({
        body: {
          ...body,
          ...slackNoticeSaid(body.locale ?? DEFAULT_USER_LOCALE, {
            message: "returnsGaveUp",
          }),
        },
        settleRendered: sql`CASE WHEN ${o.status} = 'pending' AND ${o.claimToken} IS NULL THEN ${o.settleRendered} ELSE 'said:' END`,
        settleState: sql`nullif(${o.settleState}, 'settled')`,
        ...outdatesDraw(),
      })
      .where(eq(o.id, id));
  }
  if (rows.length > 0) await wakeSlack(tx, "outbox");
}

/**
 * The one line a thread hears, for each turn that handed work on, while the
 * giver's budget keeps what came back from it: it comes once there is room.
 */
export const returnsBudgetNotices = {
  gaveUpSession: (
    tx: Database,
    { sessionId, turnSequence }: { sessionId: string; turnSequence: number },
  ): Promise<void> =>
    gaveUp(
      tx,
      sql`SELECT 'returns_budget:' || l.id || ':' || ${turnSequence}::text
        FROM session_links l WHERE l.session_id = ${sessionId}::uuid`,
    ),
  gaveUpTopic: (tx: Database, armedTurnId: string): Promise<void> =>
    gaveUp(
      tx,
      sql`SELECT ${`${MENTION_RETRY_NOTICE_KEY_PREFIX}${budgetTopicKey(armedTurnId)}`}::text`,
    ),
  tellSession: (
    tx: Database,
    { sessionId, turnSequence }: { sessionId: string; turnSequence: number },
  ): Promise<unknown> =>
    tellSession(
      tx,
      sessionId,
      "returnsBudget",
      (linkId) => `returns_budget:${linkId}:${turnSequence}`,
    ),
  tellTopic: (
    tx: Database,
    topic: Parameters<typeof tellItsThread>[1],
  ): Promise<void> =>
    tellTopic(tx, topic, "returnsBudget", budgetTopicKey(topic.armedTurnId)),
};
