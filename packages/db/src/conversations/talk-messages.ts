import type {
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
} from "@werft-ai/contracts";
import {
  type AnswerHeld,
  isStoredSourceSet,
  type SourceKey,
  type SourcePlace,
  sourceSetOf,
  type TalkMessage,
  type TalkThread,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { sessionVisibleTo } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  finalAnswers,
  firstTurnSources,
  fromSessions,
  sessionAlias,
  sessionCleanedUp,
  unknownlyCalled,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { answerChannelsRead } from "./answer-channels.ts";
import { taskTitle } from "./conversation-read-tools.ts";
import { topicHidden, wentToHidden } from "./hidden-conversations.ts";
import {
  ANSWER_DELETED,
  answersForLaterTurns,
  inputTexts,
  POSTS_OF_TURN,
  toldWorkElsewhere,
} from "./input-texts.ts";
import { threadWorkSession } from "./session-work.ts";

/** What a turn held, of its `told` column. */
export function heldOf(told: unknown): AnswerHeld {
  const kept = told as { sources?: unknown; notes?: unknown } | null;
  if (kept === null || !isStoredSourceSet(kept.sources)) {
    return { sources: [], notes: true };
  }
  const { direct, inherited, overflow } = sourceSetOf(kept.sources);
  return {
    sources: [...direct, ...inherited],
    notes: overflow || kept.notes !== false,
  };
}

/** How much of a thread's last result the list of threads tells. */
const THREAD_RESULT_CHARS = 240;

type MessageRow = {
  id: ConversationInputId;
  at: Date | string;
  web: boolean;
  team_id: string | null;
  channel_id: string | null;
  ts: string | null;
  thread_ts: string | null;
  turn_id: ConversationTurnId | null;
  heard_unknown: boolean | null;
  sources: unknown;
  told: unknown;
  told_work_elsewhere: boolean | null;
  answer_posts: { team_id: string; channel_id: string; ts: string }[];
  threads: ConversationTopicId[];
};

/**
 * Messages of a talk that its summary does not hold, oldest first: the oldest
 * `limit` of them, or with `newest` the newest. Web text and the agent's
 * answers are read here; a message written in Slack comes with where it is. What
 * a turn answered that had heard of work one not known to be a member called for
 * is told no more: whoever needs it looks that work up again.
 * One that went to a thread an owner hid is left out, as is one Slack deleted.
 * With `before`, only those written before the message that turn answers.
 *
 * Of a whole DM (`conversationId`) they are its messages in every thread not
 * hidden, summed up or not, up to `until` and older than `olderThan`.
 */
export async function talkMessages(
  tx: Database,
  of: { floorTopicId: string } | { conversationId: string },
  options: {
    limit: number;
    newest?: boolean;
    before?: ConversationTurnId;
    olderThan?: string;
    until?: Date;
  },
): Promise<TalkMessage[]> {
  const order = sql.raw(options.newest === true ? "DESC" : "ASC");
  const { before, olderThan, until } = options;
  const inTalk = (topicId: SQL) =>
    "floorTopicId" in of
      ? sql`${topicId} = ${of.floorTopicId}::uuid`
      : sql`${topicId} IN (SELECT tp.id FROM conversation_topics tp
          WHERE tp.conversation_id = ${of.conversationId}::uuid
            AND NOT ${topicHidden("tp")})`;
  const asked = [
    ...("floorTopicId" in of
      ? [
          sql`NOT EXISTS (
            SELECT 1 FROM conversation_topic_summary_sources src
            JOIN conversation_topic_summaries su ON su.id = src.summary_id
            WHERE src.message_id = said.id
              AND su.topic_id = ${of.floorTopicId}::uuid)`,
        ]
      : []),
    ...(before === undefined
      ? []
      : [
          sql`(said.at, said.id) < (
            SELECT a.at, a.id FROM said a
            JOIN conversation_turn_queue aq ON aq.input_id = a.id
            WHERE aq.turn_id = ${before}::uuid)`,
        ]),
    ...(olderThan === undefined
      ? []
      : [
          sql`(said.at, said.id) < (
            SELECT a.at, a.id FROM said a WHERE a.id = ${olderThan}::uuid)`,
        ]),
    ...(until === undefined
      ? []
      : [sql`said.at <= ${until.toISOString()}::timestamptz`]),
  ];
  const rows = rowsOf<MessageRow>(
    await tx.execute(sql`
      WITH said AS (
        SELECT i.id, i.workspace_id, i.received_at AS at, true AS web,
          i.slack_team_id AS team_id, i.slack_channel_id AS channel_id,
          i.slack_ts AS ts, i.topic_id
        FROM conversation_inputs i
        WHERE ${inTalk(sql`i.topic_id`)}
          AND i.client_message_id IS NOT NULL
        UNION ALL
        SELECT t.* FROM (
          SELECT DISTINCT ON (q.input_id) q.input_id, ct.workspace_id,
            ct.created_at, false, e.team_id, e.channel_id, e.ts, ct.topic_id
          FROM conversation_turns ct
          JOIN conversation_turn_queue q ON q.turn_id = ct.id
          LEFT JOIN LATERAL (
            SELECT en.team_id, en.channel_id, en.ts
            FROM conversation_engagements en
            WHERE en.conversation_turn_id = ct.id AND en.kind = 'mention'
            ORDER BY en.ts LIMIT 1) e ON true
          WHERE ${inTalk(sql`ct.topic_id`)} AND ct.origin = 'm2'
            AND NOT EXISTS (SELECT 1 FROM conversation_inputs w
              WHERE w.id = q.input_id AND w.client_message_id IS NOT NULL)
          ORDER BY q.input_id, ct.created_at) t
      ), picked AS (
        SELECT said.* FROM said
        WHERE NOT ${wentToHidden({
          id: sql`said.id`,
          workspaceId: sql`said.workspace_id`,
          teamId: sql`said.team_id`,
          channelId: sql`said.channel_id`,
          ts: sql`said.ts`,
        })}
          AND NOT EXISTS (
            SELECT 1 FROM deleted_sources d
            WHERE d.workspace_id = said.workspace_id
              AND d.team_id = said.team_id AND d.channel_id = said.channel_id
              AND d.ts = said.ts)
          ${sql.join(
            asked.map((each) => sql`AND ${each}`),
            sql` `,
          )}
        ORDER BY said.at ${order}, said.id ${order}
        LIMIT ${options.limit}
      )
      SELECT p.id, p.at, p.web, p.team_id, p.channel_id, p.ts,
        pt.slack_thread_ts AS thread_ts, an.id AS turn_id,
        an.heard_unknown, an.sources, an.told,
        an.told_work_elsewhere,
        COALESCE(an.posts, '[]'::jsonb) AS answer_posts,
        ARRAY(SELECT mt.topic_id::text FROM conversation_message_threads mt
          WHERE mt.message_id = p.id AND mt.moved_at IS NULL
          ORDER BY mt.placed_at) AS threads
      FROM picked p
      JOIN conversation_topics pt ON pt.id = p.topic_id
      LEFT JOIN LATERAL (
        SELECT ct.id, ct.sources, ct.told, ct.caller_unknown AS heard_unknown,
          ${toldWorkElsewhere()} AS told_work_elsewhere, (
          SELECT jsonb_agg(jsonb_build_object('team_id', oi.team_id,
            'channel_id', o.channel_id, 'ts', o.slack_ts))
          FROM slack_outbox o
          JOIN slack_installations oi ON oi.id = o.installation_id
          WHERE ${POSTS_OF_TURN} AND o.slack_ts IS NOT NULL) AS posts
        FROM conversation_turns ct
        JOIN conversation_turn_queue q ON q.turn_id = ct.id
        WHERE q.input_id = p.id AND ct.topic_id = p.topic_id
          AND ct.state = 'decided' AND ct.answer_text IS NOT NULL
          AND NOT ${ANSWER_DELETED}
        ORDER BY ct.ended_at DESC LIMIT 1) an ON true
      ORDER BY p.at, p.id`),
  );
  const texts = await inputTexts(
    tx,
    rows.flatMap((row) => (row.web ? [row.id] : [])),
  );
  const turnIds = rows.flatMap((row) =>
    row.turn_id === null ? [] : [row.turn_id],
  );
  const answers = await answersForLaterTurns(tx, turnIds);
  const channelsRead = await answerChannelsRead(tx, turnIds);
  return rows.map((row) => {
    const post: SourcePlace | null =
      row.team_id === null || row.channel_id === null || row.ts === null
        ? null
        : { teamId: row.team_id, channelId: row.channel_id, ts: row.ts };
    const set = sourceSetOf(row.sources);
    const untold = set.overflow || row.heard_unknown === true;
    const answer =
      row.turn_id === null || untold ? undefined : answers.get(row.turn_id);
    const sources = [...set.direct, ...set.inherited];
    return {
      id: row.id,
      at: new Date(row.at),
      said: row.web ? (texts.get(row.id) ?? null) : null,
      post,
      threadTs: row.thread_ts,
      web: row.web,
      threads: row.threads,
      ...(row.turn_id !== null && untold && { answerUntold: true }),
      answer:
        answer === undefined
          ? null
          : {
              ...(row.turn_id !== null && { turnId: row.turn_id }),
              text: answer.text,
              sources,
              elsewhere:
                row.told_work_elsewhere === true ||
                (row.turn_id !== null && channelsRead.has(row.turn_id)) ||
                sources.some(
                  ({ place }) =>
                    place !== null && !place.channelId.startsWith("D"),
                ),
              posts: row.answer_posts.map((each) => ({
                teamId: each.team_id,
                channelId: each.channel_id,
                ts: each.ts,
              })),
              held: heldOf(row.told),
            },
    };
  });
}

/** Whether a turn of the session ran with memory no record names the folders of. */
export const handedUnknownMemory = (sessionId: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM turns mt
  WHERE mt.session_id = ${sessionId} AND mt.started_at IS NOT NULL
    AND mt.memory_access IS DISTINCT FROM 'off'
    AND mt.memory_folder_ids IS NULL)`;

/**
 * The threads of the DM a talk is in that have work its person sees, the one
 * worked on last first: what each is named, how it stands and what it last
 * came to. None an owner hid. A result is left out where it is not known which
 * folders of memory its work was handed.
 */
export async function talkThreads(
  tx: Database,
  conversation: { id: string; personUserId: string },
  limit: number,
  resultChars = THREAD_RESULT_CHARS,
): Promise<TalkThread[]> {
  const s = sessionAlias("sessions");
  const viewer = {
    userId: conversation.personUserId,
    apiKeyId: null,
    agentIds: [],
  };
  const rows = rowsOf<{
    topic_id: ConversationTopicId;
    session_id: SessionId;
    title: string | null;
    title_sources: unknown;
    named_by_person: boolean | null;
    status: string;
    updated_at: Date | string;
    turn_id: string | null;
    turn_sources: unknown;
    unknown_memory: boolean | null;
    stays_private: boolean;
  }>(
    await tx.execute(sql`
      SELECT work.topic_id, ${s}.id AS session_id,
        ${taskTitle(tx, s, viewer)} AS title,
        CASE WHEN ${s}.title_source IN ('derived', 'generated') THEN (
          ${firstTurnSources("sessions")}) END AS title_sources,
        ${s}.title_source = 'user' AS named_by_person,
        ${s}.status, ${s}.updated_at, ${s}.stays_private,
        done.id AS turn_id, done.sources AS turn_sources, done.unknown_memory
      ${fromSessions("sessions")}
      JOIN (
        SELECT tp.id AS topic_id, COALESCE(tp.session_id,
          ${threadWorkSession(sql`tp.agent_id`, sql`tp.id`)}) AS session_id
        FROM conversation_topics tp
        WHERE tp.conversation_id = ${conversation.id}::uuid AND NOT tp.floor
          AND NOT ${topicHidden("tp")}
        OFFSET 0) work ON work.session_id = ${s}.id
      LEFT JOIN LATERAL (
        SELECT t.id, t.sources,
          ${handedUnknownMemory(sql`t.session_id`)} AS unknown_memory
        FROM turns t WHERE t.session_id = ${s}.id AND t.status = 'completed'
        ORDER BY t.sequence DESC LIMIT 1) done ON true
      WHERE ${sessionVisibleTo(tx, viewer)}
        AND NOT ${sessionCleanedUp(sql`${s}.id`)}
      ORDER BY ${s}.updated_at DESC, ${s}.id
      LIMIT ${limit}`),
  );
  const turnOf = ({ turn_id }: { turn_id: string | null }) =>
    turn_id === null ? [] : [Number(turn_id)];
  const answers = await finalAnswers(tx, rows.flatMap(turnOf));
  const unknown = await unknownlyCalled(
    tx,
    rows.map((row) => row.session_id),
  );
  return rows.map((row) => {
    const unknownCaller = unknown.get(row.session_id);
    const titled = sourceSetOf(row.title_sources);
    const came = sourceSetOf(row.turn_sources);
    const [answer] = turnOf(row).map((id) => answers.get(id));
    // Past its list, a deleted source would not be seen.
    const title = titled.overflow ? null : row.title;
    const tellable = !came.overflow && row.unknown_memory !== true;
    const result = tellable ? (answer?.slice(0, resultChars) ?? null) : null;
    const sources: SourceKey[] = [
      ...(title === null ? [] : [...titled.direct, ...titled.inherited]),
      ...(result === null ? [] : [...came.direct, ...came.inherited]),
    ];
    return {
      topicId: row.topic_id,
      sessionId: row.session_id,
      title,
      status: row.status,
      result,
      ...(!tellable &&
        answer !== undefined && {
          untold: [...came.direct, ...came.inherited],
        }),
      at: new Date(row.updated_at),
      sources,
      // As `titleDeletedAt` judges a title.
      titleSources: title === null ? [] : titled.direct,
      namedByPerson: row.named_by_person === true,
      staysPrivate: row.stays_private,
      ...(unknownCaller !== undefined && { unknownCaller }),
    };
  });
}
