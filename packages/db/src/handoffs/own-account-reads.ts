import type { ConversationReadTool } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { ownAccountsUsedIn, wordsFrom } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// What a DM's topic read of tasks that used its person's own MCP accounts, and
// what a session holds that such a topic opened. Read from what the server
// kept of the turns' reads: a topic's later turns go on with what its earlier
// ones read, so a topic is judged whole.

/**
 * Shows the tasks of the topic's own thread. The second is a tool of older
 * releases, whose turns still name it.
 */
const THREAD_READS = ["read_thread", "read_task_progress"];
/** Shows what the DM's other topics answered. */
const TOPIC_READS: ConversationReadTool = "read_turns";

const uuids = (ids: Iterable<string>) =>
  sql`${`{${[...ids].join(",")}}`}::uuid[]`;
const names = (tools: string[]) => sql`${`{${tools.join(",")}}`}::text[]`;

type Read = { kind: "topic" | "session" | "person"; id: string };

/**
 * The work of a DM's thread that is in no Slack thread, or that a message of
 * the DM's talk went to: the talk is told what came of it, unasked.
 */
const workOfTopic = sql`
  SELECT tp.session_id WHERE tp.session_id IS NOT NULL
  UNION
  SELECT th.session_id FROM conversation_message_threads mt
  JOIN conversation_topics th ON th.id = mt.topic_id
  WHERE mt.floor_topic_id = tp.id AND th.session_id IS NOT NULL`;

/** The links of a DM topic's thread, open and closed, each by its own index. */
const linksOfThread = (closed: SQL) => sql`
  SELECT l.session_id FROM slack_installations i
  JOIN session_links l ON l.installation_id = i.id
    AND l.surface_ref = tp.slack_channel_id || ':' || tp.slack_thread_ts
  WHERE i.workspace_id = tp.workspace_id AND l.session_id IS NOT NULL
    AND l.closed_at ${closed}`;

/**
 * What the turns of the DM topics read: tasks, other topics, and, where what
 * they read is not listed whole, the person themselves.
 */
async function readBy(
  db: Database,
  topicIds: Iterable<string>,
): Promise<Read[]> {
  return rowsOf<Read>(
    await db.execute(sql`
      WITH ran AS (
        SELECT t.topic_id, t.conversation_id, t.workspace_id, t.sources,
          c.person_user_id, p.read_tools,
          -- A permit from before the tools' names were kept may have used any.
          p.turn_id IS NOT NULL AND p.read_tools IS NULL AS unnamed
        FROM conversation_turns t
        JOIN conversations c ON c.id = t.conversation_id AND c.kind = 'dm'
        LEFT JOIN conversation_turn_permits p ON p.turn_id = t.id
        WHERE t.topic_id = ANY(${uuids(topicIds)})
      )
      SELECT 'topic' AS kind, o.topic_id::text AS id
      FROM ran JOIN conversation_turns o
        ON o.conversation_id = ran.conversation_id AND o.topic_id IS NOT NULL
      WHERE ran.unnamed OR ${TOPIC_READS} = ANY(ran.read_tools)
      UNION
      SELECT 'session', l.session_id::text
      FROM ran JOIN conversation_topics tp ON tp.id = ran.topic_id
      CROSS JOIN LATERAL (${linksOfThread(sql`IS NULL`)}
        UNION ${linksOfThread(sql`IS NOT NULL`)}) l
      WHERE ran.unnamed OR ran.read_tools && ${names(THREAD_READS)}
      UNION
      SELECT 'session', w.session_id::text
      FROM ran JOIN conversation_topics tp ON tp.id = ran.topic_id
      CROSS JOIN LATERAL (${workOfTopic}) w
      WHERE tp.floor OR ran.unnamed
        OR ran.read_tools && ${names(THREAD_READS)}
      UNION
      -- A task's post read in a DM, whichever of its threads holds it.
      SELECT 'session', o.session_id::text
      FROM ran
      CROSS JOIN LATERAL jsonb_array_elements(
        coalesce(ran.sources -> 'direct', '[]')
          || coalesce(ran.sources -> 'inherited', '[]')) k
      JOIN slack_outbox o ON o.channel_id = k ->> 'channel_id'
        AND o.slack_ts = k ->> 'ts' AND o.workspace_id = ran.workspace_id
      WHERE k ->> 'channel_id' LIKE 'D%' AND o.session_id IS NOT NULL
      UNION
      -- Work it was told of, wherever that was done.
      SELECT 'session', w.work_id::text
      FROM conversation_turns t JOIN agent_work_reads w ON w.turn_id = t.id
      WHERE t.topic_id = ANY(${uuids(topicIds)})
      UNION
      SELECT 'person', ran.person_user_id::text
      FROM ran WHERE coalesce(ran.sources ? 'overflow', false)`),
  );
}

/**
 * The sessions, with the work each was told of in turn. A session tells on what
 * it held of the ones its words came from, but only what they were told of
 * before it took them; they are not named, since `ownAccountsUsedIn` goes back
 * to them itself.
 */
async function toldOf(
  db: Database,
  sessionIds: Iterable<string>,
): Promise<string[]> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      WITH RECURSIVE held(id, until, source) AS (
        SELECT unnest(${uuids(sessionIds)}), 'infinity'::timestamptz, false
        UNION
        SELECT next.* FROM held CROSS JOIN LATERAL (
          SELECT f.source_id, s.created_at, true
          FROM ${wordsFrom} f JOIN sessions s ON s.id = f.session_id
          WHERE f.session_id = held.id
          UNION ALL
          SELECT w.work_id, 'infinity'::timestamptz, false
          FROM agent_work_reads w
          WHERE w.session_id = held.id AND w.read_at <= held.until
        ) next
      )
      SELECT DISTINCT id::text FROM held WHERE NOT source`),
  );
  return rows.map((row) => row.id);
}

/**
 * The DM topics that opened the sessions, or those they were copied from. A
 * session is found by its open thread too: its turn keeps it only once it
 * has started.
 */
async function openedFrom(
  db: Database,
  sessionIds: Iterable<string>,
): Promise<string[]> {
  const rows = rowsOf<{ topic_id: string }>(
    await db.execute(sql`
      WITH RECURSIVE held(id) AS (
        SELECT s.id FROM sessions s WHERE s.id = ANY(${uuids(sessionIds)})
        UNION
        SELECT s.forked_from_session_id FROM held
        JOIN sessions s ON s.id = held.id
        WHERE s.forked_from_session_id IS NOT NULL
      )
      SELECT t.topic_id::text AS topic_id
      FROM held JOIN conversation_turn_sessions o ON o.session_id = held.id
      JOIN conversation_turns t ON t.id = o.turn_id
      JOIN conversations c ON c.id = t.conversation_id AND c.kind = 'dm'
      WHERE t.topic_id IS NOT NULL
      UNION
      SELECT tp.id::text
      FROM held JOIN session_links l ON l.session_id = held.id
        AND l.closed_at IS NULL
      JOIN conversation_topics tp ON tp.agent_id = l.agent_id
        AND tp.slack_channel_id = l.channel_id
        AND tp.slack_thread_ts = l.thread_id
        AND tp.conversation_kind = 'dm'
      UNION
      SELECT tp.id::text
      FROM held JOIN conversation_topics tp ON tp.session_id = held.id`),
  );
  return rows.map((row) => row.topic_id);
}

/** Each id once, those `take` was given before left out. */
function once() {
  const taken = new Set<string>();
  return (ids: string[]) => {
    const fresh = [...new Set(ids)].filter((id) => !taken.has(id));
    for (const id of fresh) taken.add(id);
    return fresh;
  };
}

/**
 * The people whose own MCP accounts the tasks used that the DM topic read,
 * and those a task it read was opened from, however far back.
 */
export async function ownAccountsReadIn(
  db: Database,
  topicIds: string[],
): Promise<string[]> {
  const people = new Set<string>();
  const newTopics = once();
  const newSessions = once();
  let topics = newTopics(topicIds);
  while (topics.length > 0) {
    const read = await readBy(db, topics);
    const of = (kind: Read["kind"]) =>
      read.flatMap((one) => (one.kind === kind ? [one.id] : []));
    for (const person of of("person")) people.add(person);
    const tasks = of("session");
    const sessions = newSessions(
      tasks.length > 0 ? await toldOf(db, tasks) : [],
    );
    for (const sessionId of sessions) {
      for (const person of await ownAccountsUsedIn(db, sessionId)) {
        people.add(person);
      }
    }
    const back = sessions.length > 0 ? await openedFrom(db, sessions) : [];
    topics = newTopics([...of("topic"), ...back]);
  }
  return [...people];
}

/** The people whose own MCP accounts the session used, or was told from. */
export async function ownAccountsHeldIn(
  db: Database,
  sessionId: string,
): Promise<string[]> {
  const held = await toldOf(db, [sessionId]);
  const used = new Set<string>();
  for (const id of held) {
    for (const person of await ownAccountsUsedIn(db, id)) used.add(person);
  }
  const told = await ownAccountsReadIn(db, await openedFrom(db, held));
  return [...new Set([...used, ...told])];
}
