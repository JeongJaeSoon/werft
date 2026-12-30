import {
  agentBudgetUrl,
  type BudgetZeroReader,
  budgetZeroNotice,
  type ConversationTopicId,
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  inBudgetTimeZone,
  type SlackNotice,
  slackNoticeShown,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type StoredSourceSet,
  surfaceEveryoneRow,
  type UnreadAnswerReason,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { budgetZeroReader } from "../access-control/index.ts";
import { budgetTimeZoneNow } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { turnNoticeLocale } from "./notice-locale.ts";
import { forMemberInside, readByOutsider } from "./read-by-members.ts";
import { channelInside } from "./slack-channel-left.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const KEY_PREFIX = "answer_not_read:";

/** One line per question and person asked. */
const keyOf = (question: { turnId: ConversationTurnId; questionTs: string }) =>
  `${KEY_PREFIX}${question.turnId}:${question.questionTs}`;

/** The posts in a topic that say an answer there was not read. */
export async function answersNotReadSaid(
  db: Database,
  topicId: ConversationTopicId,
): Promise<string[]> {
  return rowsOf<{ ts: string }>(
    await db.execute(sql`
      SELECT o.slack_ts AS ts FROM slack_outbox o
      JOIN conversation_turns t ON t.id = o.conversation_turn_id
      WHERE t.topic_id = ${topicId}::uuid AND o.status = 'sent'
        AND o.slack_ts IS NOT NULL
        AND left(o.dedupe_key, ${KEY_PREFIX.length}) = ${KEY_PREFIX}`),
  ).map(({ ts }) => ts);
}

/** What a mention refused for `why` is told, by who reads the line. */
function noticeOf(
  why: UnreadAnswerReason,
  reader: {
    insider: boolean;
    zero: BudgetZeroReader | null;
    budgetUrl: string | undefined;
  },
): SlackNotice {
  switch (why) {
    case "budget":
      return {
        message: reader.insider ? "budgetAccountAgent" : "budgetUntold",
      };
    case "budget_zero":
      return budgetZeroNotice(
        reader.insider ? reader.zero : null,
        reader.budgetUrl,
      );
    case "unknown_price_tokens":
      return { message: "unknownPriceTokens" };
    // That its provider refused is the company's alone to read (`for_members`).
    case "model_refused":
      return { message: "mentionExpiredShort" };
    case "model_failed":
      return { message: "mentionFailed" };
  }
}

/**
 * Tells the person a turn asked back that their answer was not read and why,
 * as a mention of theirs is told (`createPostgresMentionTurnRetries`): once
 * for the question, whatever refuses the answers after it.
 */
export async function tellAnswerNotRead(
  db: Database,
  question: {
    /** The turn of their call the question is about. */
    turnId: ConversationTurnId;
    questionTs: string;
  },
  why: UnreadAnswerReason,
  consoleOrigin: string | null,
): Promise<void> {
  const reader = {
    installationId: sql`t.slack_installation_id`,
    channelId: sql`tp.slack_channel_id`,
    slackUserId: sql`t.slack_subject ->> 'slackUserId'`,
    judgedKind: sql`t.slack_subject #>> '{subject,surface,slack_user_kind}'`,
  };
  const [turn] = rowsOf<{
    workspace_id: string;
    agent_id: string;
    sources: StoredSourceSet | null;
    installation_id: string;
    channel_id: string;
    thread_ts: string;
    slack_app_id: string;
    slack_user_id: string;
    locale: UserLocale | null;
    zero: BudgetZeroReader | null;
    inside: boolean;
    outsider: boolean;
    for_member: boolean;
  }>(
    await db.execute(sql`
      SELECT t.workspace_id, t.agent_id, t.sources,
        t.slack_installation_id AS installation_id,
        tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts,
        sa.id AS slack_app_id, t.slack_subject ->> 'slackUserId' AS slack_user_id,
        ${turnNoticeLocale(sql`t`, sql`u.locale`)} AS locale,
        ${budgetZeroReader(
          db,
          sql`t.workspace_id`,
          sql`t.agent_id`,
          sql`u.id`,
        )} AS zero,
        ${channelInside(reader.installationId, reader.channelId)} AS inside,
        ${readByOutsider(reader)} AS outsider,
        ${forMemberInside(reader)} AS for_member
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      JOIN slack_installations i ON i.id = t.slack_installation_id
      JOIN slack_apps sa ON sa.app_id = i.app_id AND sa.agent_id = t.agent_id
      LEFT JOIN users u
        ON t.requester_kind = 'user' AND u.id::text = t.requester_id
      WHERE t.id = ${question.turnId}::uuid
        AND tp.slack_thread_ts IS NOT NULL`),
  );
  if (turn === undefined) return;
  const notice = noticeOf(why, {
    insider: turn.inside && !turn.outsider,
    zero: turn.zero,
    budgetUrl: agentBudgetUrl(consoleOrigin, turn.agent_id),
  });
  const { message: tells } = notice;
  const locale = turn.locale ?? DEFAULT_USER_LOCALE;
  const lift = await budgetTimeZoneNow(db);
  const alone = slackNoticeShown(tells).to === "one";
  const place = {
    workspaceId: turn.workspace_id,
    agentId: turn.agent_id,
    appId: turn.slack_app_id,
    installationId: turn.installation_id,
    channelId: turn.channel_id,
    threadTs: turn.thread_ts,
    sessionLinkId: null,
    sessionId: null,
    dedupeKey: keyOf(question),
  };
  const outbox = createPostgresSlackOutboxStore(db);
  const everyone = alone
    ? surfaceEveryoneRow({ ...place, body: { tells, locale } })
    : null;
  if (everyone !== null) await outbox.enqueue(everyone);
  await outbox.enqueue({
    ...place,
    ...(alone
      ? { kind: "notice" as const, surfaceUserId: turn.slack_user_id }
      : {
          kind: "conversation_reply" as const,
          surfaceUserId: null,
          conversationTurnId: question.turnId,
        }),
    sources: alone ? null : turn.sources,
    body: asWerftNotice({
      tells,
      text: inBudgetTimeZone(
        slackNoticeText(locale, notice),
        lift.timeZone,
        lift.liftsOn,
      ),
      locale,
      ...(why === "model_refused" && turn.for_member
        ? {
            for_members: slackNoticeText(locale, {
              message: "mentionProviderRefused",
            }),
          }
        : {}),
      ...(notice.link_url === undefined ? {} : { link_url: notice.link_url }),
    }),
  });
}
