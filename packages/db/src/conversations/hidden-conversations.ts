import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

// What an owner hid is left out where it is read, never changed: every read
// of a conversation's words, by a person or an agent, asks one of these. The
// audit view alone does not.

/** Where a Slack thread is, as columns or values. */
type ThreadAt = {
  workspaceId: SQL;
  teamId: SQL;
  channelId: SQL;
  threadTs: SQL;
};

// The Slack code channels hidden work was moved to, each with its hiding. All
// that was said in one is of the conversation the work came from.
const HIDDEN_CODE_CHANNELS = sql`hidden_sessions mh
  JOIN code_channels mc ON mc.session_id = mh.session_id
    AND mc.channel_id IS NOT NULL
  JOIN slack_installations mi ON mi.id = mc.installation_id`;

/** Whether the channel is a code channel of work an owner hid. */
const codeChannelHidden = (at: Omit<ThreadAt, "threadTs">): SQL =>
  sql`EXISTS (SELECT 1 FROM ${HIDDEN_CODE_CHANNELS}
    WHERE mc.workspace_id = ${at.workspaceId}
      AND mi.team_id = ${at.teamId}
      AND mc.channel_id = ${at.channelId})`;

/**
 * Where each hidden conversation was held, as `hc`: its thread, and with no
 * thread each code channel its work was moved to, which is its whole.
 */
const hiddenPlaces = sql`(
  SELECT ht.id, ht.workspace_id, ht.slack_team_id, ht.slack_channel_id,
    ht.slack_thread_ts FROM hidden_conversations ht
    WHERE ht.slack_thread_ts IS NOT NULL
  UNION ALL SELECT mh.hidden_id, mc.workspace_id, mi.team_id, mc.channel_id,
    NULL FROM ${HIDDEN_CODE_CHANNELS}) hc`;

/**
 * Whether an owner hid the thread, or the work whose code channel it is in.
 * False for one with no Slack thread.
 */
export const threadHidden = (at: ThreadAt): SQL =>
  sql`(EXISTS (SELECT 1 FROM hidden_conversations hc
    WHERE hc.workspace_id = ${at.workspaceId}
      AND hc.slack_team_id = ${at.teamId}
      AND hc.slack_channel_id = ${at.channelId}
      AND hc.slack_thread_ts = ${at.threadTs})
    OR ${codeChannelHidden(at)})`;

/**
 * Whether an owner hid the topic of the `conversation_topics` row `topic`: by
 * its Slack thread, which hides every agent's topic there, or by itself.
 */
export const topicHidden = (topic: "t" | "tp"): SQL => {
  const tp = sql.raw(topic);
  return sql`(EXISTS (SELECT 1 FROM hidden_conversations hc
      WHERE hc.topic_id = ${tp}.id)
    OR ${threadHidden({
      workspaceId: sql`${tp}.workspace_id`,
      teamId: sql`${tp}.slack_team_id`,
      channelId: sql`${tp}.slack_channel_id`,
      threadTs: sql`${tp}.slack_thread_ts`,
    })})`;
};

/** `topicHidden` of the topic with this id. */
export const topicIdHidden = (topicId: SQL): SQL =>
  sql`EXISTS (SELECT 1 FROM conversation_topics tp
    WHERE tp.id = ${topicId} AND ${topicHidden("tp")})`;

/**
 * Whether the message of a talk went to a thread an owner hid: it was put
 * there, or the thread is the one under its post.
 */
export const wentToHidden = (
  message: Omit<ThreadAt, "threadTs"> & { id: SQL; ts: SQL },
): SQL => sql`(EXISTS (
    SELECT 1 FROM conversation_message_threads mt
    WHERE mt.message_id = ${message.id}
      AND ${topicIdHidden(sql`mt.topic_id`)})
  OR ${threadHidden({ ...message, threadTs: message.ts })})`;

/**
 * Whether a message that `sources` lists as direct is of a hidden
 * conversation: it was written in one, or went to a thread that is.
 */
export const directSourceHidden = (sources: SQL, workspaceId: SQL): SQL => {
  const key = sql`jsonb_array_elements(coalesce(${sources} -> 'direct',
    '[]'::jsonb)) AS k(key)`;
  const ofHidden = sql`(${topicIdHidden(sql`i.topic_id`)}
    OR ${wentToHidden({
      id: sql`i.id`,
      workspaceId: sql`i.workspace_id`,
      teamId: sql`i.slack_team_id`,
      channelId: sql`i.slack_channel_id`,
      ts: sql`i.slack_ts`,
    })})`;
  return sql`(EXISTS (SELECT 1 FROM ${key}
      JOIN conversation_inputs i ON i.id = (k.key ->> 'input_id')::uuid
      WHERE ${ofHidden})
    OR EXISTS (SELECT 1 FROM ${key}
      JOIN agents a ON a.workspace_id = ${workspaceId}
      JOIN conversation_inputs i ON i.agent_id = a.id
        AND i.slack_team_id = k.key ->> 'team_id'
        AND i.slack_channel_id = k.key ->> 'channel_id'
        AND i.slack_ts = k.key ->> 'ts'
      WHERE ${ofHidden})
    OR EXISTS (SELECT 1 FROM ${key}
      JOIN conversation_engagements e ON e.workspace_id = ${workspaceId}
        AND e.team_id = k.key ->> 'team_id'
        AND e.channel_id = k.key ->> 'channel_id' AND e.ts = k.key ->> 'ts'
      JOIN conversation_turns ct ON ct.id = e.conversation_turn_id
      WHERE ${topicIdHidden(sql`ct.topic_id`)})
    OR EXISTS (SELECT 1 FROM ${key}
      WHERE ${threadHidden({
        workspaceId,
        teamId: sql`k.key ->> 'team_id'`,
        channelId: sql`k.key ->> 'channel_id'`,
        threadTs: sql`k.key ->> 'ts'`,
      })}))`;
};

/**
 * Whether summary line `l` came, in part or whole, from the thread of one of
 * the hidden conversations `which` holds, as `hc`. A source whose thread was
 * not kept is told by its input's topic; one whose input is gone too may be
 * of any thread begun before it, so a hidden one takes the line.
 */
export const summaryLineOfHidden = (which: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM channel_summary_line_sources hs
  JOIN ${hiddenPlaces} ON hc.workspace_id = hs.workspace_id
    AND hc.slack_team_id = hs.team_id AND hc.slack_channel_id = hs.channel_id
  WHERE hs.line_id = l.id AND ${which}
    AND CASE WHEN hc.slack_thread_ts IS NULL OR hc.slack_thread_ts = hs.ts
        THEN true
      ELSE hc.slack_thread_ts = COALESCE(hs.thread_ts,
        (SELECT tp.slack_thread_ts FROM conversation_inputs i
          JOIN conversation_topics tp ON tp.id = i.topic_id
          WHERE i.id = hs.input_id),
        CASE WHEN hc.slack_thread_ts::numeric < hs.ts::numeric
          THEN hc.slack_thread_ts END) END)`;

/** Whether summary line `l` came from any thread an owner hid. */
export const summaryLineHidden = summaryLineOfHidden(sql`true`);

/**
 * Whether the post of `agentId`'s look-around at `at` is in the thread of one
 * of the hidden conversations `which` holds, as `hc`: it began the thread, or
 * the agent took it in there.
 */
export const postInHidden = (
  at: Omit<ThreadAt, "threadTs"> & { ts: SQL; agentId: SQL },
  which: SQL = sql`true`,
): SQL => sql`EXISTS (
  SELECT 1 FROM ${hiddenPlaces}
  WHERE hc.workspace_id = ${at.workspaceId}
    AND hc.slack_team_id = ${at.teamId}
    AND hc.slack_channel_id = ${at.channelId} AND ${which}
    AND (hc.slack_thread_ts IS NULL OR hc.slack_thread_ts = ${at.ts}
      OR EXISTS (SELECT 1 FROM conversation_inputs i
        JOIN conversation_topics tp ON tp.id = i.topic_id
        WHERE i.agent_id = ${at.agentId} AND i.slack_team_id = ${at.teamId}
          AND i.slack_channel_id = ${at.channelId} AND i.slack_ts = ${at.ts}
          AND tp.slack_thread_ts = hc.slack_thread_ts)))`;

/**
 * Whether proposal `p` is a look-around's of a post in such a thread: its
 * draft is a reading of what was said there.
 */
export const proposalOfHidden = (which?: SQL): SQL => sql`(
  p.source_kind = 'look_around' AND EXISTS (
    SELECT 1 FROM task_proposal_sources ps
    WHERE ps.proposal_id = p.id AND ${postInHidden(
      {
        workspaceId: sql`ps.workspace_id`,
        teamId: sql`ps.team_id`,
        channelId: sql`ps.channel_id`,
        ts: sql`ps.ts`,
        agentId: sql`p.agent_id`,
      },
      which,
    )}))`;

/**
 * Whether judgment `judgment` was of a thread an owner hid: by its turn's
 * topic, or by a message it read.
 */
export const judgmentHidden = (
  judgment: "j" | "conversation_judgments",
): SQL => {
  const j = sql.raw(judgment);
  return sql`(${topicIdHidden(sql`(SELECT jt.topic_id FROM conversation_turns jt WHERE jt.id = ${j}.turn_id)`)}
    OR EXISTS (SELECT 1 FROM ${hiddenPlaces}
      WHERE hc.workspace_id = ${j}.workspace_id
        AND hc.slack_team_id = ${j}.slack_team_id
        AND hc.slack_channel_id = ${j}.slack_channel_id
        AND (hc.slack_thread_ts IS NULL
          OR hc.slack_thread_ts = ANY(${j}.refs)
          OR hc.slack_thread_ts = ${j}.target_ts
          OR EXISTS (SELECT 1 FROM conversation_inputs i
            JOIN conversation_topics tp ON tp.id = i.topic_id
            WHERE i.agent_id = ${j}.agent_id
              AND i.slack_team_id = ${j}.slack_team_id
              AND i.slack_channel_id = ${j}.slack_channel_id
              AND i.slack_ts = ANY(${j}.refs)
              AND tp.slack_thread_ts = hc.slack_thread_ts))))`;
};

/** Whether the hiding `hc` is of topic `tp`. */
export const hidesTopic = sql`hc.workspace_id = tp.workspace_id
  AND (hc.topic_id = tp.id OR (hc.slack_team_id = tp.slack_team_id
    AND hc.slack_channel_id = tp.slack_channel_id
    AND hc.slack_thread_ts = tp.slack_thread_ts)
    OR EXISTS (SELECT 1 FROM ${HIDDEN_CODE_CHANNELS}
      WHERE mh.hidden_id = hc.id AND mi.team_id = tp.slack_team_id
        AND mc.channel_id = tp.slack_channel_id))`;

/** When an owner hid the topic with this id; null while it is not hidden. */
export const topicHiddenAt = (topicId: SQL): SQL =>
  sql`(SELECT min(hc.hidden_at) FROM conversation_topics tp
    JOIN hidden_conversations hc ON ${hidesTopic}
    WHERE tp.id = ${topicId})`;

/** When an owner hid the session with this id; null while it is not hidden. */
export const sessionHiddenAt = (sessionId: SQL): SQL =>
  sql`(SELECT min(hc.hidden_at) FROM hidden_sessions hs
    JOIN hidden_conversations hc ON hc.id = hs.hidden_id
    WHERE hs.session_id = ${sessionId})`;

/**
 * The model exchanges of the turns of the workspace's hidden topics: a hidden
 * conversation's own and, in its Slack thread, each agent's.
 */
export const hiddenExchanges = (workspaceId: string): SQL =>
  // The topics first, each by an index: the calls are very many.
  sql`SELECT cc.exchange_id FROM hidden_conversations hc
    CROSS JOIN LATERAL (
      SELECT hc.topic_id AS id WHERE hc.topic_id IS NOT NULL
      UNION SELECT tp.id FROM agents a
      JOIN conversation_topics tp ON tp.agent_id = a.id
        AND tp.slack_team_id = hc.slack_team_id
        AND tp.slack_channel_id = hc.slack_channel_id
        AND tp.slack_thread_ts = hc.slack_thread_ts
      WHERE a.workspace_id = hc.workspace_id
      UNION SELECT tp.id FROM ${HIDDEN_CODE_CHANNELS}
      JOIN agents a ON a.workspace_id = mc.workspace_id
      JOIN conversation_topics tp ON tp.agent_id = a.id
        AND tp.slack_team_id = mi.team_id
        AND tp.slack_channel_id = mc.channel_id
      WHERE mh.hidden_id = hc.id) ht
    JOIN conversation_calls cc ON cc.topic_id = ht.id
    WHERE hc.workspace_id = ${workspaceId}::uuid
      AND cc.exchange_id IS NOT NULL`;

/**
 * `topicHidden` as it is now: a caller that holds the topic's row first waits
 * for a hide under way.
 */
export async function topicHiddenNow(
  tx: Database,
  topicId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ hidden: boolean }>(
    await tx.execute(
      sql`SELECT ${topicIdHidden(sql`${topicId}::uuid`)} AS hidden`,
    ),
  );
  return row?.hidden === true;
}

/**
 * `topicHiddenNow` with the topic's row taken: until the transaction ends no
 * hide of it is made, so work begun here is found by the hide that follows.
 * The key share alone, which two that then number their input in the topic
 * (`FOR NO KEY UPDATE`) hold at once without waiting for each other's.
 */
export async function lockedTopicHidden(
  tx: Database,
  topicId: string,
): Promise<boolean> {
  await tx.execute(
    sql`SELECT 1 FROM conversation_topics WHERE id = ${topicId}::uuid FOR KEY SHARE`,
  );
  return topicHiddenNow(tx, topicId);
}

/**
 * Holds the thread against a hide of it (`shared`), or against all that joins
 * it (the hide itself), until the transaction ends. A thread may have no row
 * of its own to take.
 */
export async function lockThreadHiding(
  tx: Database,
  at: { teamId: string; channelId: string; threadTs: string },
  mode: "shared" | "exclusive",
): Promise<void> {
  const key = sql`hashtextextended(${`hidden_thread:${at.teamId}:${at.channelId}:${at.threadTs}`}, 0)`;
  await tx.execute(
    mode === "shared"
      ? sql`SELECT pg_advisory_xact_lock_shared(${key})`
      : sql`SELECT pg_advisory_xact_lock(${key})`,
  );
}

/** A Slack thread, as a post in it is known: by the install that heard it. */
type InstalledThread = {
  installationId: string;
  channelId: string;
  threadTs: string;
};

/** The id of the hiding whose work's code channel the channel is, if any. */
export async function codeChannelHidingOf(
  db: Database,
  { installationId, channelId }: Omit<InstalledThread, "threadTs">,
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT mh.hidden_id::text AS id FROM slack_installations i
      JOIN (${HIDDEN_CODE_CHANNELS}) ON mc.workspace_id = i.workspace_id
        AND mi.team_id = i.team_id
      WHERE i.id = ${installationId}::uuid AND mc.channel_id = ${channelId}
      ORDER BY mh.hidden_id LIMIT 1`),
  );
  return row?.id ?? null;
}

/**
 * The id of the hiding of the thread, one deleted before last; null when no
 * owner hid it.
 */
export async function threadHidingOf(
  db: Database,
  { installationId, channelId, threadTs }: InstalledThread,
): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT hc.id::text AS id FROM slack_installations i
      JOIN hidden_conversations hc ON hc.workspace_id = i.workspace_id
        AND hc.slack_team_id = i.team_id
      WHERE i.id = ${installationId}::uuid
        AND hc.slack_channel_id = ${channelId}
        AND hc.slack_thread_ts = ${threadTs}
      ORDER BY hc.state = 'deleted', hc.hidden_at DESC LIMIT 1`),
  );
  return row?.id ?? null;
}

/**
 * `threadHidingOf` with the thread held until the transaction ends: what
 * joins it here is found by a hide that follows, or finds one made before.
 * All of a code channel is of the thread its work came from, so that one is
 * held and asked about.
 */
export async function lockedThreadHiding(
  tx: Database,
  thread: InstalledThread,
): Promise<string | null> {
  const [found] = rowsOf<{
    team_id: string;
    channel_id: string | null;
    thread_ts: string | null;
  }>(
    await tx.execute(sql`
      SELECT i.team_id, cc.origin_channel_id AS channel_id,
        cc.origin_thread_ts AS thread_ts
      FROM slack_installations i
      LEFT JOIN (code_channels cc
        JOIN slack_installations ci ON ci.id = cc.installation_id)
        ON cc.workspace_id = i.workspace_id AND ci.team_id = i.team_id
          AND cc.channel_id = ${thread.channelId}
      WHERE i.id = ${thread.installationId}::uuid
      ORDER BY cc.created_at DESC LIMIT 1`),
  );
  if (found === undefined) return null;
  const at = {
    installationId: thread.installationId,
    channelId: found.channel_id ?? thread.channelId,
    threadTs: found.thread_ts ?? thread.threadTs,
  };
  await lockThreadHiding(tx, { teamId: found.team_id, ...at }, "shared");
  return threadHidingOf(tx, at);
}

/** How many booked deletions of the workspace were last let go, if since `since`. */
export async function releasedDeletions(
  db: Database,
  workspaceId: string,
  since: Date,
): Promise<{ count: number; at: Date } | null> {
  const [row] = rowsOf<{ count: number; at: string }>(
    await db.execute(sql`
      SELECT deletions_released AS count, deletions_released_at AS at
      FROM workspaces WHERE id = ${workspaceId}::uuid
        AND deletions_released_at > ${since.toISOString()}::timestamptz`),
  );
  return row ? { count: row.count, at: new Date(row.at) } : null;
}

/** The deletions of the workspace that are booked, and when the first begins. */
export async function bookedDeletions(
  db: Database,
  workspaceId: string,
): Promise<{ count: number; firstAt: Date } | null> {
  const [row] = rowsOf<{ count: number; first_at: string | null }>(
    await db.execute(sql`
      SELECT count(*)::int AS count, min(delete_after) AS first_at
      FROM hidden_conversations
      WHERE workspace_id = ${workspaceId}::uuid
        AND state = 'delete_scheduled' AND delete_after > now()`),
  );
  return row?.first_at
    ? { count: row.count, firstAt: new Date(row.first_at) }
    : null;
}

/** A Slack message, with the thread it is in when that is known. */
type MessageAt = {
  teamId: string;
  channelId: string;
  ts: string;
  threadTs?: string | undefined;
};

/**
 * Those of `messages` in a thread an owner hid. A thread's first message has
 * the thread's own ts; another is told by its `threadTs`, else by the topic
 * an agent took it into.
 */
export async function inHiddenThreads<M extends MessageAt>(
  db: Database,
  workspaceId: string,
  messages: readonly M[],
): Promise<M[]> {
  if (messages.length === 0) return [];
  const rows = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT m.n FROM (VALUES ${sql.join(
        messages.map(
          (message, n) =>
            sql`(${n}::int, ${message.teamId}::text, ${message.channelId}::text, ${message.ts}::text, ${message.threadTs ?? null}::text)`,
        ),
        sql`, `,
      )}) AS m (n, team_id, channel_id, ts, thread_ts)
      JOIN ${hiddenPlaces} ON hc.workspace_id = ${workspaceId}::uuid
        AND hc.slack_team_id = m.team_id AND hc.slack_channel_id = m.channel_id
      WHERE hc.slack_thread_ts IS NULL
        OR hc.slack_thread_ts IN (m.ts, m.thread_ts)
        OR EXISTS (
          SELECT 1 FROM conversation_inputs i
          JOIN conversation_topics tp ON tp.id = i.topic_id
          WHERE i.workspace_id = hc.workspace_id
            AND i.slack_team_id = m.team_id
            AND i.slack_channel_id = m.channel_id AND i.slack_ts = m.ts
            AND tp.slack_thread_ts = hc.slack_thread_ts)`),
  );
  const hidden = new Set(rows.map((row) => row.n));
  return messages.filter((_, n) => hidden.has(n));
}
