import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Channel = { teamId: string; channelId: string };
type Place = { team_id: string; channel_id: string; ts: string };

/** What the files on the channel's posts are called: of all, or of `ts`. */
async function forgetIn(
  tx: Database,
  workspaceId: string,
  { teamId, channelId }: Channel,
  ts: ReadonlySet<string> | null,
): Promise<void> {
  if (ts?.size === 0) return;
  // By their keys alone: each statement reads a post once, by any plan.
  const posts = sql`p.workspace_id = ${workspaceId}::uuid
    AND p.team_id = ${teamId} AND p.channel_id = ${channelId}
    ${ts === null ? sql`` : sql`AND p.ts = ANY(${`{${[...ts].join(",")}}`}::text[])`}`;
  // The post first, as whoever writes both does.
  await tx.execute(sql`
    UPDATE slack_post_authors p SET files = NULL
    WHERE p.files IS NOT NULL AND ${posts}`);
  await tx.execute(sql`DELETE FROM slack_held_files p WHERE ${posts}`);
}

/** The posts of the channel that `sources` of a turn names, as rows `k`. */
const namedBy = (sources: SQL, { teamId, channelId }: Channel): SQL => sql`(
  SELECT k.value ->> 'ts' AS ts FROM jsonb_array_elements(CASE
    WHEN jsonb_typeof(${sources} -> 'direct') = 'array'
    THEN ${sources} -> 'direct' ELSE '[]'::jsonb END) k
  WHERE k.value ->> 'team_id' = ${teamId}
    AND k.value ->> 'channel_id' = ${channelId}) k`;

/**
 * Forgets what the files are called on every post of `channels`, on those
 * `messages` gives the places of (team_id, channel_id, ts), and on those of
 * the thread: a post says no thread, so it is known by what took it in. One
 * that only the sessions hidden as `hiddenId` were told of, and that another
 * thread of the channel holds, is that thread's.
 */
export async function forgetFilesOfPosts(
  tx: Database,
  workspaceId: string,
  of: {
    channels: readonly Channel[];
    thread: (Channel & { threadTs: string }) | null;
    topics: SQL;
    hiddenId: string;
    messages: SQL;
  },
): Promise<void> {
  const tsOf = async (query: SQL) =>
    rowsOf<{ ts: string }>(await tx.execute(query)).map(({ ts }) => ts);
  for (const channel of of.channels) {
    await forgetIn(tx, workspaceId, channel, null);
  }
  const places = new Map<string, Channel & { ts: Set<string> }>();
  for (const each of rowsOf<Place>(
    await tx.execute(sql`
      SELECT * FROM (${of.messages}) m (team_id, channel_id, ts)
      WHERE m.ts IS NOT NULL`),
  )) {
    const key = `${each.team_id}:${each.channel_id}`;
    const at = places.get(key) ?? {
      teamId: each.team_id,
      channelId: each.channel_id,
      ts: new Set(),
    };
    places.set(key, at);
    at.ts.add(each.ts);
  }
  for (const at of places.values()) await forgetIn(tx, workspaceId, at, at.ts);
  const { thread, topics } = of;
  if (thread === null) return;
  const { teamId, channelId, threadTs } = thread;
  const own = new Set([
    threadTs,
    ...(await tsOf(sql`
      SELECT DISTINCT k.ts FROM conversation_turns ct
      CROSS JOIN LATERAL ${namedBy(sql`ct.sources`, thread)}
      WHERE ct.topic_id IN (${topics})`)),
  ]);
  const told = (
    await tsOf(sql`
      SELECT DISTINCT k.ts FROM hidden_sessions hs
      JOIN turns t ON t.session_id = hs.session_id
      CROSS JOIN LATERAL ${namedBy(sql`t.sources`, thread)}
      WHERE hs.hidden_id = ${of.hiddenId}::uuid`)
  ).filter((ts) => !own.has(ts));
  if (told.length > 0) {
    const these = sql`${`{${told.join(",")}}`}::text[]`;
    const other = sql`tp.workspace_id = ${workspaceId}::uuid
      AND tp.slack_team_id = ${teamId} AND tp.slack_channel_id = ${channelId}
      AND tp.slack_thread_ts <> ${threadTs}`;
    const held = new Set(
      await tsOf(sql`
        SELECT tp.slack_thread_ts AS ts FROM conversation_topics tp
          WHERE ${other} AND tp.slack_thread_ts = ANY(${these})
        UNION SELECT i.slack_ts FROM conversation_inputs i
          WHERE i.slack_ts = ANY(${these}) AND EXISTS (
            SELECT 1 FROM conversation_topics tp
            WHERE tp.id = i.topic_id AND ${other} OFFSET 0)
        UNION SELECT said.ts FROM conversation_topics tp
          CROSS JOIN LATERAL (SELECT k.ts FROM conversation_turns ct
            CROSS JOIN LATERAL ${namedBy(sql`ct.sources`, thread)}
            WHERE ct.topic_id = tp.id OFFSET 0) said
          WHERE ${other} AND said.ts = ANY(${these})`),
    );
    for (const ts of told) if (!held.has(ts)) own.add(ts);
  }
  await forgetIn(tx, workspaceId, thread, own);
}
