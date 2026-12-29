import {
  type ConversationTopicId,
  type ConversationTurnId,
  parseSessionId,
  SLACK_NOTICE_MESSAGES,
  slackMessageUrl,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type PendingConversationTask,
  type StoredSourceSet,
  type SurfaceOutboxBody,
  webTaskKey,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  type AskRow,
  askedThreadTs,
  askOfTurn,
  lockedDeletedSource,
  markWorkLate,
  taskOpenerOf,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  condition,
  joinOn,
  sessionMadeUnderKey,
  sessionOfRequestInput,
  turnInputHanded,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { conversationReplyDedupeKey } from "./conversation-replies.ts";
import { AFTER_TURN_CLOSED_LINK_GRACE } from "./link-posting.ts";
import { conversationTurnLocale } from "./notice-locale.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/**
 * Whether the work turn `t` decided on is not to begin any more: it was decided
 * over a day ago, or, where its person was shown a draft of it, they started it
 * over a day ago. A draft not started yet waits, however long.
 */
export const workLate = (t: SQL) => sql`(CASE
  WHEN EXISTS (SELECT 1 FROM web_task_drafts wl WHERE wl.turn_id = ${t}.id)
    THEN EXISTS (SELECT 1 FROM web_task_drafts wl WHERE wl.turn_id = ${t}.id
      AND wl.accepted_at <= now() - ${AFTER_TURN_CLOSED_LINK_GRACE})
  ELSE coalesce(${t}.ended_at <= now() - ${AFTER_TURN_CLOSED_LINK_GRACE}, false)
  END)`;

/** The session a Slack message's spawn_task made; null for none. */
export async function slackTaskSession(
  db: Database,
  task: Pick<PendingConversationTask, "wokenBy" | "openedByTs"> & {
    conversationId: string;
    agentId: string;
    thread: Pick<
      PendingConversationTask["thread"],
      "installationId" | "teamId" | "channelId" | "threadTs" | "messageTs"
    >;
  },
): Promise<string | null> {
  if (task.wokenBy !== null) {
    // Its first turn takes no post: the link it opened tells.
    const link = await openedLink(db, task);
    return link === undefined
      ? null
      : sessionMadeUnderKey(db, {
          principal: link.workspace_id,
          key: link.id,
        });
  }
  // Turn 1 took the mention as its input, and the request names it.
  return sessionOfRequestInput(db, task.conversationId, {
    join: (requestInputId) =>
      joinOn(sql`JOIN conversation_inputs i ON i.id::text = ${requestInputId}`),
    matches: condition(sql`i.agent_id = ${task.agentId}::uuid
        AND i.slack_team_id = ${task.thread.teamId}
        AND i.slack_channel_id = ${task.thread.channelId}
        AND i.slack_ts = ${task.thread.messageTs}`),
  });
}

/** The link the task opened of its thread, whatever became of it since. */
export async function openedLink(
  executor: Database,
  {
    thread,
    openedByTs,
  }: {
    openedByTs: string;
    thread: Pick<
      PendingConversationTask["thread"],
      "installationId" | "channelId" | "threadTs"
    >;
  },
) {
  const [link] = rowsOf<{ id: string; workspace_id: string }>(
    await executor.execute(sql`
      SELECT id, workspace_id FROM session_links
      WHERE installation_id = ${thread.installationId}::uuid
        AND channel_id = ${thread.channelId}
        AND thread_id = ${thread.threadTs}
        AND opened_by_ts = ${openedByTs}`),
  );
  return link;
}

type LateRow = AskRow & {
  id: ConversationTurnId;
  workspace_id: string;
  agent_id: string;
  conversation_id: string;
  installation_id: string | null;
  routed_session_id: string | null;
  sources: StoredSourceSet | null;
  thread_ts: string | null;
  floor: boolean;
  web_channel_id: string | null;
  web_ts: string | null;
};

export type LateAsk = {
  row: LateRow;
  named: NonNullable<SurfaceOutboxBody["not_started"]>[number];
};

/**
 * What the topic's messages in Slack asked for that is not to begin any more
 * and was not told of yet, oldest first, `turnId`'s among them: none when that
 * one is not. Leaves out what began after all, and whose message was deleted.
 * Read before the turn is settled, as deletes are held off for it.
 */
export async function lateAsksOf(
  db: Database,
  { turnId, topicId }: { turnId: string; topicId: ConversationTopicId },
): Promise<LateAsk[]> {
  const rows = rowsOf<LateRow>(
    await db.execute(sql`
      SELECT t.id, t.workspace_id, t.agent_id, t.conversation_id,
        t.slack_installation_id AS installation_id, t.routed_session_id,
        coalesce((SELECT d.sources FROM web_task_drafts d
          WHERE d.turn_id = t.id), t.sources) AS sources,
        ${askedThreadTs} AS thread_ts, tp.floor, e.*,
        i.slack_channel_id AS web_channel_id, i.slack_ts AS web_ts
      FROM conversation_turns t
      JOIN conversation_topics tp ON tp.id = t.topic_id
      LEFT JOIN LATERAL ${askOfTurn()} e ON t.slack_installation_id IS NOT NULL
      LEFT JOIN conversation_turn_queue q ON q.turn_id = t.id
        AND t.slack_installation_id IS NULL
      LEFT JOIN conversation_inputs i ON i.id = q.input_id
      WHERE t.topic_id = ${topicId}::uuid AND t.origin = 'm2'
        AND t.state = 'decided'
        AND t.decision IN ('spawn_task', 'route_to_task')
        AND t.task_effect IS NULL AND t.given_up_at IS NULL
        AND t.task_refused IS NULL AND coalesce(e.ts, i.slack_ts) IS NOT NULL
        AND ${workLate(sql`t`)}
      ORDER BY t.created_at, t.id`),
  );
  if (!rows.some(({ id }) => id === turnId)) return [];
  const asks: LateAsk[] = [];
  for (const row of rows) {
    const channelId = row.channel_id ?? row.web_channel_id;
    const ts = row.ts ?? row.web_ts;
    if (channelId === null || ts === null) continue;
    const deleted = await db.transaction((tx) =>
      lockedDeletedSource(tx, {
        workspaceId: row.workspace_id,
        sessionId: null,
        sources: row.sources,
        throughTurn: null,
      }),
    );
    if (deleted !== null) continue;
    const threadTs = row.floor ? undefined : (row.thread_ts ?? undefined);
    asks.push({
      row,
      named: {
        at: new Date(Number(ts) * 1000).toISOString(),
        url: slackMessageUrl(channelId, ts, threadTs),
      },
    });
  }
  return asks;
}

/** The turn's session or input was written, by a run that ended before its mark. */
async function begun(db: Database, row: LateRow): Promise<boolean> {
  if (row.routed_session_id !== null) {
    const handed = turnInputHanded({
      workspaceId: row.workspace_id,
      sessionId: parseSessionId(row.routed_session_id),
      turnId: row.id,
    });
    const [read] = rowsOf<{ handed: boolean }>(
      await db.execute(sql`SELECT ${handed} AS handed`),
    );
    return read?.handed === true;
  }
  const made =
    row.installation_id === null
      ? await sessionMadeUnderKey(db, {
          principal: row.workspace_id,
          key: webTaskKey(row.id),
        })
      : await slackTaskSession(db, {
          wokenBy: row.woken_by,
          openedByTs: taskOpenerOf(row.id, row),
          conversationId: row.conversation_id,
          agentId: row.agent_id,
          thread: {
            installationId: row.installation_id,
            teamId: row.team_id,
            channelId: row.channel_id,
            threadTs: row.thread_ts ?? row.ts,
            messageTs: row.ts,
          },
        });
  return made !== null;
}

/**
 * Lets one turn of the topic at a time be settled as late, so the next finds
 * whether it was told of. Taken before the turn.
 */
export async function lockLateWork(
  tx: Database,
  topicId: ConversationTopicId,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
    'late_work:' || ${topicId}::text, 0))`);
}

/**
 * Says of `asks` in their topic, in one post, that they are not begun, and
 * marks each of the others so: it is not begun from then on, and says nothing
 * as it is settled. In the transaction that settles the turn, under
 * `lockLateWork`. One being begun or settled right now is left to itself.
 */
export async function tellLateWork(
  tx: Database,
  task: {
    turnId: ConversationTurnId;
    topicId: ConversationTopicId;
    workspaceId: string;
    agentId: string;
    floor: boolean;
    at: {
      appId: string;
      installationId: string;
      channelId: string;
      threadTs: string;
    };
  },
  asks: readonly LateAsk[],
): Promise<void> {
  const told: LateAsk["named"][] = [];
  for (const { row, named } of asks) {
    if (
      row.id === task.turnId ||
      (await markWorkLate(tx, row.id, () => begun(tx, row)))
    ) {
      told.push(named);
    }
  }
  if (told.length === 0) return;
  const locale = await conversationTurnLocale(tx, task.turnId);
  await createPostgresSlackOutboxStore(tx).enqueue({
    workspaceId: task.workspaceId,
    agentId: task.agentId,
    appId: task.at.appId,
    installationId: task.at.installationId,
    kind: "conversation_reply",
    channelId: task.at.channelId,
    threadTs: task.floor ? "" : task.at.threadTs,
    surfaceUserId: null,
    sessionLinkId: null,
    sessionId: null,
    body: asWerftNotice({
      tells: "taskLate",
      text: SLACK_NOTICE_MESSAGES[locale].taskLate,
      locale,
      not_started: told,
      ...(task.floor && { in_talk: true as const }),
    }),
    dedupeKey: conversationReplyDedupeKey(task.turnId),
    // It holds none of their words.
    sources: null,
    conversationTurnId: task.turnId,
  });
}
