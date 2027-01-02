import type {
  HiddenSessionRelation,
  SessionState,
  SessionStatus,
} from "@werft-ai/contracts";
import {
  type ChannelOwners,
  type ConversationParties,
  type HidingConversation,
  type HidingPlaceView,
  type HidingRef,
  publicStatus,
  type SessionViewer,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import {
  channelKindOf,
  conversationVisibleTo,
  readScope,
  sessionStarter,
  sessionVisibleTo,
  sharedWithPerson,
  teamTalkOpen,
  teamTalkOpenTo,
  workspaceAdmin,
} from "../access-control/index.ts";
import { agentIdOfRelease } from "../agents/index.ts";
import {
  servedTitle,
  topicHidden,
  topicInSlack,
} from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import {
  actionableOfSession,
  isPullRequestRow,
  privateSession,
  sessionAlias,
  sessionMadeUnderLinkKey,
  sessionStateWord,
  wordsFrom,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

// What one conversation to hide is: the Slack thread or DM topic, and every
// session opened from it.

export type HidingPlace = {
  workspaceId: string;
  /** Every agent's topic there is the conversation's. */
  thread: { teamId: string; channelId: string; threadTs: string } | null;
  /** The topic it was found by: the whole place of one kept on the web alone. */
  topicId: string | null;
  /** The session it was found by: the whole place of one no thread holds. */
  sessionId: string | null;
};

type PlaceRow = {
  topic_id: string | null;
  team_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
};

const placeOfRow = (
  workspaceId: string,
  row: PlaceRow | undefined,
  sessionId: string | null,
): HidingPlace => ({
  workspaceId,
  thread:
    row?.team_id && row.channel_id && row.thread_ts
      ? {
          teamId: row.team_id,
          channelId: row.channel_id,
          threadTs: row.thread_ts,
        }
      : null,
  topicId: row?.topic_id ?? null,
  sessionId,
});

/** The place, or for one in a code channel the thread its work came from. */
async function whereItBegan(
  db: Database,
  place: HidingPlace,
): Promise<HidingPlace> {
  const { workspaceId, thread } = place;
  if (thread === null) return place;
  const [row] = rowsOf<PlaceRow & { session_id: string }>(
    await db.execute(sql`
      SELECT NULL AS topic_id, i.team_id, cc.origin_channel_id AS channel_id,
        cc.origin_thread_ts AS thread_ts, cc.session_id::text AS session_id
      FROM code_channels cc
      JOIN slack_installations i ON i.id = cc.installation_id
      WHERE cc.workspace_id = ${workspaceId}::uuid
        AND i.team_id = ${thread.teamId} AND cc.channel_id = ${thread.channelId}
      ORDER BY cc.created_at DESC LIMIT 1`),
  );
  return row === undefined
    ? place
    : placeOfRow(workspaceId, row, place.sessionId ?? row.session_id);
}

/** The place of the workspace's topic; null for no such topic. */
async function placeOfTopic(
  db: Database,
  workspaceId: string,
  topicId: string,
): Promise<HidingPlace | null> {
  const [row] = rowsOf<PlaceRow>(
    await db.execute(sql`
      SELECT tp.id::text AS topic_id, tp.slack_team_id AS team_id,
        tp.slack_channel_id AS channel_id, tp.slack_thread_ts AS thread_ts
      FROM conversation_topics tp
      WHERE tp.id = ${topicId}::uuid
        AND tp.workspace_id = ${workspaceId}::uuid`),
  );
  return row === undefined
    ? null
    : whereItBegan(db, placeOfRow(workspaceId, row, null));
}

/**
 * The place of the workspace's session: the topic whose turn opened it, else
 * the thread it is linked to, its open link before a closed one, else itself.
 * One that does work another session handed on is in that session's.
 */
async function placeOfSession(
  db: Database,
  workspaceId: string,
  sessionId: string,
): Promise<HidingPlace | null> {
  const [session] = rowsOf<{ giver_id: string | null }>(
    await db.execute(sql`
      SELECT handed_from_session_id::text AS giver_id FROM sessions
      WHERE id = ${sessionId}::uuid
        AND workspace_id = ${workspaceId}::uuid`),
  );
  if (session === undefined) return null;
  if (session.giver_id !== null) {
    return placeOfSession(db, workspaceId, session.giver_id);
  }
  const [row] = rowsOf<PlaceRow>(
    await db.execute(sql`
      SELECT * FROM (
        -- A thread's own work, which a turn of the talk beside it opened.
        SELECT -1 AS near, tp.created_at AS at, tp.id::text AS topic_id,
          tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
          tp.slack_thread_ts AS thread_ts
        FROM conversation_topics tp
        WHERE tp.session_id = ${sessionId}::uuid
        UNION ALL
        SELECT 0, ct.created_at, tp.id::text, tp.slack_team_id,
          tp.slack_channel_id, tp.slack_thread_ts
        FROM conversation_turn_sessions ts
        JOIN conversation_turns ct ON ct.id = ts.turn_id
        JOIN conversation_topics tp ON tp.id = ct.topic_id
        WHERE ts.session_id = ${sessionId}::uuid
        UNION ALL
        SELECT 0, h.created_at, tp.id::text, tp.slack_team_id,
          tp.slack_channel_id, tp.slack_thread_ts
        FROM agent_handoffs h
        JOIN conversation_topics tp ON tp.id = h.giver_topic_id
        WHERE h.receiver_session_id = ${sessionId}::uuid
        UNION ALL
        SELECT CASE WHEN l.closed_at IS NULL THEN 1 ELSE 2 END, l.created_at,
          NULL, i.team_id, l.channel_id, l.thread_id
        FROM session_links l
        JOIN slack_installations i ON i.id = l.installation_id
        WHERE l.session_id = ${sessionId}::uuid
        UNION ALL
        SELECT 3, p.created_at, NULL, i.team_id, p.channel_id, p.thread_ts
        FROM thread_personal_sessions p
        JOIN slack_installations i ON i.id = p.installation_id
        WHERE p.session_id = ${sessionId}::uuid
      ) found
      ORDER BY near, at LIMIT 1`),
  );
  return whereItBegan(db, placeOfRow(workspaceId, row, sessionId));
}

/**
 * The thread of a Slack message the workspace holds something of; of any in a
 * code channel, the thread its work came from.
 */
async function placeOfMessage(
  db: Database,
  workspaceId: string,
  ref: Extract<HidingRef, { by: "slack" }>,
): Promise<HidingPlace | null> {
  const threadTs = ref.threadTs ?? ref.ts;
  const [row] = rowsOf<PlaceRow & { session_id: string | null }>(
    await db.execute(sql`
      SELECT * FROM (
        SELECT -1 AS near, cc.created_at AS at, NULL::text AS topic_id,
          i.team_id, cc.origin_channel_id AS channel_id,
          cc.origin_thread_ts AS thread_ts, cc.session_id::text AS session_id
        FROM code_channels cc
        JOIN slack_installations i ON i.id = cc.installation_id
        WHERE cc.workspace_id = ${workspaceId}::uuid
          AND cc.channel_id = ${ref.channelId}
        UNION ALL
        SELECT 0 AS near, tp.created_at AS at, tp.id::text AS topic_id,
          tp.slack_team_id AS team_id, tp.slack_channel_id AS channel_id,
          tp.slack_thread_ts AS thread_ts, NULL::text AS session_id
        FROM agents a JOIN conversation_topics tp ON tp.agent_id = a.id
        WHERE a.workspace_id = ${workspaceId}::uuid
          AND tp.slack_channel_id = ${ref.channelId}
          AND tp.slack_thread_ts = ${threadTs}
        UNION ALL
        SELECT 1, l.created_at, NULL, i.team_id, l.channel_id, l.thread_id,
          l.session_id::text
        FROM slack_installations i
        JOIN session_links l ON l.installation_id = i.id
        WHERE i.workspace_id = ${workspaceId}::uuid
          AND l.channel_id = ${ref.channelId} AND l.thread_id = ${threadTs}
        UNION ALL
        SELECT 2, p.created_at, NULL, i.team_id, p.channel_id, p.thread_ts,
          p.session_id::text
        FROM slack_installations i
        JOIN thread_personal_sessions p ON p.installation_id = i.id
        WHERE i.workspace_id = ${workspaceId}::uuid
          AND p.channel_id = ${ref.channelId} AND p.thread_ts = ${threadTs}
        UNION ALL
        SELECT 3, tp.created_at, tp.id::text, tp.slack_team_id,
          tp.slack_channel_id, tp.slack_thread_ts, NULL
        FROM conversation_inputs m
        JOIN conversation_topics tp ON tp.id = m.topic_id
        WHERE m.workspace_id = ${workspaceId}::uuid
          AND m.slack_channel_id = ${ref.channelId}
          AND m.slack_ts = ${ref.ts}
        UNION ALL
        -- A post of the talk itself, which has no input row and no thread.
        SELECT 4, tp.created_at, tp.id::text, tp.slack_team_id,
          tp.slack_channel_id, tp.slack_thread_ts, NULL
        FROM conversation_engagements e
        JOIN conversation_turns ct ON ct.id = e.conversation_turn_id
        JOIN conversation_topics tp ON tp.id = ct.topic_id
        WHERE e.workspace_id = ${workspaceId}::uuid
          AND e.channel_id = ${ref.channelId} AND e.ts = ${ref.ts}
          AND tp.floor
      ) found
      ORDER BY near, at DESC LIMIT 1`),
  );
  return row === undefined
    ? null
    : placeOfRow(workspaceId, row, row.session_id);
}

/** The place `ref` names; a session's prefix finds one `shown` lets it find. */
export async function placeOfRef(
  db: Database,
  workspaceId: string,
  ref: HidingRef,
  shown: SQL = sql`false`,
): Promise<HidingPlace | null> {
  switch (ref.by) {
    case "id":
      return (
        (await placeOfSession(db, workspaceId, ref.id)) ??
        placeOfTopic(db, workspaceId, ref.id)
      );
    case "slack":
      return placeOfMessage(db, workspaceId, ref);
    case "session_prefix": {
      const [found] = rowsOf<{ id: string }>(
        await db.execute(sql`
          SELECT ${sessions.id}::text AS id FROM ${sessions}
          WHERE ${sessions.workspaceId} = ${workspaceId}::uuid
            AND ${sessions.id}
              BETWEEN ${`${ref.prefix}-0000-0000-0000-000000000000`}::uuid
              AND ${`${ref.prefix}-ffff-ffff-ffff-ffffffffffff`}::uuid
            AND ${shown}
          ORDER BY ${sessions.createdAt} DESC LIMIT 1`),
      );
      return found === undefined
        ? null
        : placeOfSession(db, workspaceId, found.id);
    }
  }
}

/** The ids of the conversation's topics, as a query. */
export function topicsAt({ workspaceId, thread, topicId }: HidingPlace): SQL {
  if (thread === null) return sql`SELECT ${topicId}::uuid`;
  return sql`SELECT tp.id FROM agents a
    JOIN conversation_topics tp ON tp.agent_id = a.id
      AND tp.slack_team_id = ${thread.teamId}
      AND tp.slack_channel_id = ${thread.channelId}
      AND tp.slack_thread_ts = ${thread.threadTs}
    WHERE a.workspace_id = ${workspaceId}::uuid`;
}

/** The code channels, as `cc`, the conversation's work was moved to. */
const codeChannelsAt = ({ workspaceId, thread, sessionId }: HidingPlace) =>
  sql`(SELECT c.channel_id, c.session_id, ci.team_id FROM code_channels c
    JOIN slack_installations ci ON ci.id = c.installation_id
    WHERE c.workspace_id = ${workspaceId}::uuid AND c.channel_id IS NOT NULL
      AND (c.session_id = ${sessionId}::uuid
        OR (ci.team_id = ${thread?.teamId ?? null}
          AND c.origin_channel_id = ${thread?.channelId ?? null}
          AND c.origin_thread_ts = ${thread?.threadTs ?? null}))) cc`;

/** The ids of the sessions moved to `codeChannelsAt`, as a query. */
export const sessionsMovedFrom = (place: HidingPlace): SQL =>
  sql`SELECT cc.session_id FROM ${codeChannelsAt(place)}`;

/** Each of `codeChannelsAt`. */
export const codeChannelsOf = async (db: Database, place: HidingPlace) =>
  rowsOf<{ team_id: string; channel_id: string }>(
    await db.execute(
      sql`SELECT DISTINCT cc.team_id, cc.channel_id
        FROM ${codeChannelsAt(place)} ORDER BY cc.team_id, cc.channel_id`,
    ),
  ).map((row) => ({ teamId: row.team_id, channelId: row.channel_id }));

/**
 * `topicsAt`, and every agent's topics in the code channels its work was moved
 * to: what stops with the conversation, and goes with it.
 */
export const topicsWithCodeChannelsAt = (place: HidingPlace): SQL => sql`
  ${topicsAt(place)}
  UNION SELECT tp.id FROM ${codeChannelsAt(place)}
    JOIN agents a ON a.workspace_id = ${place.workspaceId}::uuid
    JOIN conversation_topics tp ON tp.agent_id = a.id
      AND tp.slack_team_id = cc.team_id AND tp.slack_channel_id = cc.channel_id`;

// Built on call: sessions/index.ts may still be loading when a cycle reaches here.
const linkMade = () => sessionMadeUnderLinkKey("l");

/**
 * The sessions the turns of `topics` opened, and those they handed work to. One
 * a turn of the talk opened in a thread is that thread's, not the talk's.
 */
const sessionsOfTopics = (topics: SQL): SQL => sql`
  SELECT ts.session_id AS id FROM conversation_turns ct
    JOIN conversation_turn_sessions ts ON ts.turn_id = ct.id
    WHERE ct.topic_id IN (${topics})
      AND NOT EXISTS (SELECT 1 FROM conversation_topics own
        WHERE own.session_id = ts.session_id)
  UNION SELECT tp.session_id FROM conversation_topics tp
    WHERE tp.id IN (${topics}) AND tp.session_id IS NOT NULL
  UNION SELECT h.receiver_session_id FROM agent_handoffs h
    WHERE h.giver_topic_id IN (${topics})
      AND h.receiver_session_id IS NOT NULL`;

/**
 * The sessions of the Slack channel's thread, or with none of all of it, by
 * whichever install of `installs`, which it reads as `i`.
 */
function sessionsInSlack(installs: SQL, channelId: SQL, threadTs?: string) {
  const inThread = (column: SQL) =>
    threadTs === undefined ? sql`` : sql`AND ${column} = ${threadTs}`;
  const links = sql`${installs}
    JOIN session_links l ON l.installation_id = i.id
      AND l.channel_id = ${channelId} ${inThread(sql`l.thread_id`)}`;
  return sql`SELECT l.session_id AS id FROM ${links}
      WHERE l.session_id IS NOT NULL
    -- One made and not linked yet.
    UNION SELECT ${linkMade().session} FROM ${links} ${linkMade().join}
      WHERE l.session_id IS NULL AND ${linkMade().made}
    UNION SELECT p.session_id FROM ${installs}
      JOIN thread_personal_sessions p ON p.installation_id = i.id
        AND p.channel_id = ${channelId} ${inThread(sql`p.thread_ts`)}`;
}

/** The session, and those of people's own that do work asked for in it. */
const itselfAt = ({ sessionId }: HidingPlace) =>
  sql`SELECT s.id FROM sessions s WHERE s.id = ${sessionId}::uuid
    UNION SELECT w.session_id FROM session_own_work w
      WHERE w.of_session_id = ${sessionId}::uuid`;

/**
 * The ids of the sessions opened from the conversation where it began, as a
 * query: not those of its code channels but the one moved there.
 */
export function sessionsWhereItBegan(place: HidingPlace): SQL {
  const { workspaceId, thread } = place;
  const opened = sessionsOfTopics(topicsAt(place));
  if (thread === null) return sql`${opened} UNION ${itselfAt(place)}`;
  const installs = sql`(SELECT id FROM slack_installations
    WHERE workspace_id = ${workspaceId}::uuid
      AND team_id = ${thread.teamId}) i`;
  return sql`${opened}
    UNION ${sessionsInSlack(installs, sql`${thread.channelId}`, thread.threadTs)}
    UNION ${sessionsMovedFrom(place)}`;
}

/** The ids of the sessions opened from the conversation, as a query. */
function sessionsAt(place: HidingPlace): SQL {
  const installs = sql`${codeChannelsAt(place)}
    JOIN slack_installations i ON i.team_id = cc.team_id
      AND i.workspace_id = ${place.workspaceId}::uuid`;
  return sql`${sessionsWhereItBegan(place)} UNION ${itselfAt(place)}
    UNION ${sessionsOfTopics(topicsWithCodeChannelsAt(place))}
    UNION ${sessionsInSlack(installs, sql`cc.channel_id`)}`;
}

type HeldSession = {
  id: string;
  relation: HiddenSessionRelation;
  /** Of one that does work another of these handed on, that one. */
  giverId?: string;
};

/** The sessions that do work one of `ids` handed on, each with its giver. */
const handedBy = async (db: Database, ids: readonly string[]) =>
  rowsOf<{ id: string; giver_id: string }>(
    await db.execute(sql`
      SELECT h.receiver_session_id AS id, h.giver_session_id AS giver_id
      FROM agent_handoffs h
      WHERE h.giver_session_id IN ${idsIn(ids)}
        AND h.receiver_session_id IS NOT NULL`),
  );

/**
 * Every session of the conversation but those deleted with it before: a copy
 * is one forked from any of its own or that carries one on, or a copy's. One
 * that does work a session handed on is what that session is.
 */
export async function heldAt(
  db: Database,
  place: HidingPlace,
): Promise<HeldSession[]> {
  const idsOf = async (query: SQL) =>
    rowsOf<{ id: string }>(await db.execute(query)).map((row) => row.id);
  let last = await idsOf(sessionsAt(place));
  const held = new Map<string, HeldSession>(
    last.map((id) => [id, { id, relation: "own" }]),
  );
  // A generation of copies at a time: PostgreSQL guesses a recursive read of
  // them at far above what it starts compiling a statement at.
  while (last.length > 0) {
    const copies = await idsOf(sql`
      SELECT w.session_id AS id FROM ${wordsFrom} w
      WHERE w.source_id IN ${idsIn(last)}`);
    last = copies.filter((id) => !held.has(id));
    for (const id of last) held.set(id, { id, relation: "copy" });
  }
  if (held.size === 0) return [];
  // Handed work hands nothing on and has no copy, so this is the last step.
  const handed = await handedBy(db, [...held.keys()]);
  for (const { id, giver_id: giverId } of handed) {
    const relation = held.get(giverId)?.relation ?? "own";
    held.set(id, { id, relation, giverId });
  }
  const deleted = await idsOf(sql`
    SELECT hs.session_id AS id FROM hidden_sessions hs
    JOIN hidden_conversations hc ON hc.id = hs.hidden_id
    WHERE hs.session_id IN ${idsIn([...held.keys()])} AND hc.state = 'deleted'`);
  for (const id of deleted) held.delete(id);
  return [...held.values()];
}

/** Whether anything is at the place but what was deleted with it before. */
export async function holdsAnything(
  db: Database,
  place: HidingPlace,
): Promise<boolean> {
  const held = await heldAt(db, place);
  if (held.some((session) => session.relation === "own")) return true;
  // A deletion leaves no turn of its topics.
  const turns = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM conversation_turns ct
      WHERE ct.topic_id IN (${topicsWithCodeChannelsAt(place)}) LIMIT 1`),
  );
  return turns.length > 0;
}

/** A session as a reader finds it. */
type SessionOfPlace = HeldSession & {
  /** Whether they may see it, whatever hid it. */
  visible: boolean;
  /** It does work another agent handed on. */
  handed: boolean;
  /** It is shown to one person alone. */
  personal: boolean;
  /** Who started it. */
  personUserId: string | null;
};

/** The sessions as the viewer finds them, its own first. */
async function seenBy(
  db: Database,
  held: readonly HeldSession[],
  viewer: SessionViewer,
): Promise<SessionOfPlace[]> {
  if (held.length === 0) return [];
  const rows = rowsOf<Omit<SessionOfPlace, keyof HeldSession> & { id: string }>(
    await db.execute(sql`
      SELECT ${sessions.id}::text AS id,
        ${sessions}.handed_by_agent_id IS NOT NULL AS handed,
        ${privateSession(sessionAlias("sessions"))} AS personal,
        (${sessionStarter})::text AS "personUserId",
        ${sessionVisibleTo(db, viewer)} IS TRUE AS visible
      FROM ${sessions} WHERE ${sessions.id} IN ${idsIn(held.map(({ id }) => id))}
      ORDER BY ${sessions.createdAt}, ${sessions.id}`),
  );
  const byId = new Map(held.map((session) => [session.id, session]));
  const ofRelation = (relation: HiddenSessionRelation) =>
    rows.flatMap((row) => {
      const session = byId.get(row.id);
      return session?.relation === relation ? [{ ...session, ...row }] : [];
    });
  return [...ofRelation("own"), ...ofRelation("copy")];
}

/** Every session of the conversation as the viewer finds it. */
export const sessionsOfPlace = async (
  db: Database,
  place: HidingPlace,
  viewer: SessionViewer,
) => seenBy(db, await heldAt(db, place), viewer);

/** The copies among sessions hidden together, each with its giver if any. */
export async function copiesAmong(
  db: Database,
  among: readonly HeldSession[],
  viewer: SessionViewer,
): Promise<SessionOfPlace[]> {
  const copies = among.filter((session) => session.relation === "copy");
  if (copies.length === 0) return [];
  const givers = new Map(
    (
      await handedBy(
        db,
        among.map((session) => session.id),
      )
    ).map((row) => [row.id, row.giver_id]),
  );
  return seenBy(
    db,
    copies.map((copy) => {
      const giverId = givers.get(copy.id);
      return giverId === undefined ? copy : { ...copy, giverId };
    }),
    viewer,
  );
}

type Topic = {
  id: string;
  visible: boolean;
  /** Of a code channel its work was moved to. */
  moved: boolean;
  agent_id: string;
  asker: string | null;
  kind: "channel" | "private_channel" | "dm" | "web";
  /** Of an agent's talk with a team: what was written in it, or a thread. */
  team_talk: "talk" | "thread" | null;
  /** That team no longer manages the agent. */
  closed: boolean;
  last_at: Date | string;
};

/**
 * The topic `tp` is a talk itself and no thread. A hiding ends a talk, and a
 * team's is told from its threads afterwards by having no session of its own.
 */
const talkItself = sql`(tp.floor
  OR (tp.conversation_kind = 'team' AND tp.session_id IS NULL))`;

/**
 * The conversation's topics: those of where it began before those of its code
 * channels, and of each those the viewer may see first.
 */
async function topicsOfPlace(
  db: Database,
  place: HidingPlace,
  viewer: SessionViewer,
): Promise<Topic[]> {
  return rowsOf<Topic>(
    await db.execute(sql`
      SELECT tp.id::text AS id, tp.agent_id::text AS agent_id,
        (${conversationVisibleTo(viewer, sql`tp.conversation_id`)}
          OR ${teamTalkOpenTo(db, viewer.apiKeyId === null ? viewer.userId : null, sql`c`)}) AS visible,
        tp.id NOT IN (${topicsAt(place)}) AS moved,
        CASE WHEN c.kind = 'dm' THEN 'dm'
          WHEN c.kind = 'team' THEN 'web'
          WHEN ${channelKindOf(sql`c`)} = 'public_channel' THEN 'channel'
          ELSE 'private_channel' END AS kind,
        CASE WHEN c.kind = 'team' THEN
          CASE WHEN ${talkItself} THEN 'talk' ELSE 'thread' END END AS team_talk,
        c.kind = 'team' AND NOT ${teamTalkOpen(sql`c`)} AS closed,
        CASE WHEN c.kind = 'dm' THEN c.person_user_id::text ELSE (
          SELECT ct.requester_id FROM conversation_turns ct
          WHERE ct.topic_id = tp.id AND ct.requester_kind = 'user'
          ORDER BY ct.created_at LIMIT 1) END AS asker,
        coalesce((SELECT max(ct.created_at) FROM conversation_turns ct
          WHERE ct.topic_id = tp.id), tp.created_at) AS last_at
      FROM conversation_topics tp
      JOIN conversations c ON c.id = tp.conversation_id
      WHERE tp.id IN (${topicsWithCodeChannelsAt(place)})
      ORDER BY moved, visible DESC, tp.id = ${place.topicId}::uuid DESC,
        tp.created_at, tp.id`),
  );
}

type SessionDetail = {
  id: string;
  title: string | null;
  status: SessionStatus;
  state: SessionState;
  waiting: number;
  agent_id: string | null;
  requested_by: string | null;
  last_at: Date | string;
  kind: HidingPlaceView["kind"];
};

const idsIn = (ids: readonly string[]) =>
  sql`(${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;

async function detailsOf(
  db: Database,
  viewer: SessionViewer,
  ids: readonly string[],
): Promise<Map<string, SessionDetail>> {
  if (ids.length === 0) return new Map();
  const rows = rowsOf<SessionDetail>(
    await db.execute(sql`
      SELECT ${sessions.id}::text AS id, ${servedTitle("sessions", { db, viewer })} AS title,
        ${sessions.status} AS status, ${sessionStateWord(db)} AS state,
        (SELECT count(*)::int FROM (${actionableOfSession(db)}) open) AS waiting,
        ${agentIdOfRelease(sessions.agentReleaseId)}::text AS agent_id,
        ${sessions.createdByUserId}::text AS requested_by,
        coalesce(${sessions.lastTurnAt}, ${sessions.createdAt}) AS last_at,
        CASE (SELECT t.requester_kind FROM turns t
            WHERE t.session_id = ${sessions.id} AND t.sequence = 1)
          WHEN 'routine' THEN 'routine' ELSE 'web' END AS kind
      FROM ${sessions} WHERE ${sessions.id} IN ${idsIn(ids)}`),
  );
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Whether work of one of the sessions ended with nobody knowing how: a turn
 * still says so, or a rule closed the session over it and kept its workspace.
 */
export async function leftUnsettled(
  db: Database,
  sessionIds: readonly string[],
): Promise<boolean> {
  if (sessionIds.length === 0) return false;
  const found = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM sessions s WHERE s.id IN ${idsIn(sessionIds)}
        AND (s.workspace_retained_until IS NOT NULL OR EXISTS (
          SELECT 1 FROM turns t WHERE t.session_id = s.id
            AND t.status = 'outcome_unknown'))
      LIMIT 1`),
  );
  return found.length > 0;
}

/** What the conversation left where neither a hide nor a delete reaches. */
async function leftElsewhere(
  db: Database,
  place: HidingPlace,
  topicIds: readonly string[],
  sessionIds: readonly string[],
) {
  const { workspaceId, thread } = place;
  const ids = sessionIds.length === 0 ? sql`(NULL::uuid)` : idsIn(sessionIds);
  const [row] = rowsOf<{
    pull_requests: string[];
    summarized: boolean;
    routines: { id: string; agentId: string; name: string }[];
  }>(
    await db.execute(sql`
      SELECT ARRAY(SELECT p.url FROM session_outcomes p
          WHERE p.session_id IN ${ids} AND ${isPullRequestRow(sql`p.type`)}
          ORDER BY p.created_at, p.url) AS pull_requests,
        EXISTS (SELECT 1 FROM channel_summary_line_sources hs
          WHERE hs.workspace_id = ${workspaceId}::uuid
            AND ((hs.team_id = ${thread?.teamId ?? null}
              AND hs.channel_id = ${thread?.channelId ?? null}
              AND ${thread?.threadTs ?? null}::text IN (hs.ts, hs.thread_ts))
            OR (hs.team_id, hs.channel_id) IN (
              SELECT cc.team_id, cc.channel_id
              FROM ${codeChannelsAt(place)})))
          AS summarized,
        (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id,
            'agentId', r.agent_id, 'name', r.name) ORDER BY r.created_at, r.id),
            '[]'::jsonb)
          FROM routine_proposals p JOIN routines r ON r.id = p.routine_id
          WHERE p.topic_id = ANY(${`{${topicIds.join(",")}}`}::uuid[])
            AND r.deleted_at IS NULL) AS routines`),
  );
  return {
    pullRequests: row?.pull_requests ?? [],
    summarized: row?.summarized ?? false,
    routines: row?.routines ?? [],
    unsettled: await leftUnsettled(db, sessionIds),
  };
}

/** `ConversationParties`, but for what Slack alone knows. */
export type Between =
  | Extract<
      ConversationParties,
      { kind: "personal" | "shared" | "closed_talk" }
    >
  | {
      kind: "team";
      /** The private Slack channel it is in. */
      channel: { teamId: string; channelId: string } | null;
    };

/**
 * Whether an active owner sees a session shown to people or a team chosen for
 * it; null for any other, and for one a conversation asked for.
 */
async function ownersInShare(
  db: Database,
  workspaceId: string,
  sessionId: string,
): Promise<boolean | null> {
  const [row] = rowsOf<{ owners: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ${workspaceId}::uuid
          AND ${workspaceAdmin(db, sql`m.workspace_id`, sql`m.user_id`)}
          AND m.disabled_at IS NULL AND u.disabled_at IS NULL
          AND (${sessions.createdByUserId} = m.user_id
            OR ${sql.join(sharedWithPerson(sql`m.user_id`), sql` OR `)}))
        AS owners
      FROM ${sessions} WHERE ${sessions.id} = ${sessionId}::uuid
        AND ${sessions.parentConversationId} IS NULL
        AND ${readScope(sql`${sessions}`)} IN ('people', 'team')`),
  );
  return row?.owners ?? null;
}

/** Whom the conversation is between, by where it began. */
async function betweenOf(
  db: Database,
  place: HidingPlace,
  topic: Topic | undefined,
  own: readonly SessionOfPlace[],
  seen: boolean,
): Promise<Between> {
  const { workspaceId, thread } = place;
  if (topic?.team_talk) {
    return topic.closed && !seen
      ? { kind: "closed_talk" }
      : { kind: "team", channel: null };
  }
  const kind = topic?.kind ?? (await threadKind(db, place));
  // Only a DM is one person's: a kind not known is not.
  if (kind !== "dm" && kind !== null) {
    return {
      kind: "team",
      channel: kind === "private_channel" ? thread : null,
    };
  }
  const alone = own.find((session) => session.id === place.sessionId) ?? own[0];
  if (kind === null && !alone?.personal) {
    const owners = alone && (await ownersInShare(db, workspaceId, alone.id));
    return owners === undefined || owners === null
      ? { kind: "team", channel: null }
      : { kind: "shared", owners };
  }
  const personUserId = topic?.asker ?? alone?.personUserId ?? null;
  const live = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ${workspaceId}::uuid
        AND m.user_id = ${personUserId}::uuid
        AND m.disabled_at IS NULL AND u.disabled_at IS NULL`),
  );
  return {
    kind: "personal",
    personUserId,
    departed: personUserId !== null && live.length === 0,
  };
}

/** Whether the place is a talk itself, with a thread beside it that stays. */
async function threadsStayBeside(
  db: Database,
  { topicId, thread }: HidingPlace,
): Promise<boolean> {
  if (topicId === null || thread !== null) return false;
  const found = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM conversation_topics talk
      JOIN conversation_topics tp ON tp.conversation_id = talk.conversation_id
        AND tp.id <> talk.id
      WHERE talk.id = ${topicId}::uuid AND talk.id IN (
          SELECT tp.id FROM conversation_topics tp
          WHERE tp.id = ${topicId}::uuid AND ${talkItself})
        AND NOT ${topicHidden("tp")} LIMIT 1`),
  );
  return found.length > 0;
}

export type SeenPlace = {
  between: Between;
  /**
   * The reader may see a part of it where it began: a topic or, but for a
   * channel's thread, a session opened there. One who sees its code channel
   * alone is told nothing of where its work came from. Nobody sees what was
   * written in a team's talk that is closed, whatever they see of the sessions
   * opened there.
   */
  seen: boolean;
  /** It is an agent's talk with a team, or a thread of one. */
  inTeamTalk: boolean;
  /** The session, else the topic, that names it to this reader. */
  nameId: string;
  /** The session it is kept by, whoever reads. */
  sessionId: string | null;
  conversation: HidingConversation;
};

/**
 * Whether one who sees a session of the place sees the place. A channel's
 * thread is seen by who may read it there, whatever they see of its sessions.
 */
async function namedBySessions(
  db: Database,
  place: HidingPlace,
  began: Topic | undefined,
  viewer: SessionViewer,
): Promise<boolean> {
  const { workspaceId, thread } = place;
  if (thread === null) return true;
  if (began !== undefined) return began.kind === "dm";
  if ((await threadKind(db, place)) !== "private_channel") return true;
  const doors = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM conversations c
      WHERE c.workspace_id = ${workspaceId}::uuid AND c.kind = 'channel'
        AND c.team_id = ${thread.teamId} AND c.channel_id = ${thread.channelId}
        AND ${conversationVisibleTo(viewer, sql`c.id`)} LIMIT 1`),
  );
  return doors.length > 0;
}

/** Whether one of the sessions was opened where the conversation began. */
async function anyWhereItBegan(
  db: Database,
  place: HidingPlace,
  sessionIds: readonly string[],
): Promise<boolean> {
  if (sessionIds.length === 0) return false;
  const found = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM (${sessionsWhereItBegan(place)}) began
      WHERE began.id IN ${idsIn(sessionIds)} LIMIT 1`),
  );
  return found.length > 0;
}

/**
 * The conversation as the viewer is shown it, by the parts they may see.
 * `among` are the sessions hidden with it, once it is. Null when nothing is
 * there.
 */
export async function readPlace(
  db: Database,
  place: HidingPlace,
  viewer: SessionViewer,
  /** What a hiding of the place keeps of it. */
  kept?: { sessions: readonly HeldSession[]; inSlack: boolean },
): Promise<SeenPlace | null> {
  const topics = await topicsOfPlace(db, place, viewer);
  const held = await seenBy(
    db,
    kept?.sessions ?? (await heldAt(db, place)),
    viewer,
  );
  const own = held.filter((session) => session.relation === "own");
  const began = topics.find((t) => !t.moved);
  const seen =
    topics.some((t) => t.visible && !t.moved) ||
    (!(began?.team_talk === "talk" && began.closed) &&
      (await namedBySessions(db, place, began, viewer)) &&
      (await anyWhereItBegan(
        db,
        place,
        own.filter((session) => session.visible).map((session) => session.id),
      )));
  // Work handed on names the conversation only once nothing else of it is left.
  const spoken =
    topics.length > 0 || own.some((session) => !session.handed)
      ? own.filter((session) => !session.handed)
      : own;
  // The one it was found by, if they see it, else the first they do.
  const named =
    spoken.find((s) => s.visible && s.id === place.sessionId) ??
    spoken.find((s) => s.visible) ??
    spoken.find((s) => s.id === place.sessionId) ??
    spoken[0];
  const topic = topics[0];
  // One who sees a part is told by nothing that there is a session they do not.
  const told =
    !seen || named?.visible ? named : own.find((session) => session.visible);
  const nameId = told?.id ?? topic?.id;
  if (nameId === undefined) return null;
  const shown = held.filter((session) => session.visible);
  const details = await detailsOf(db, viewer, [
    ...new Set([
      ...shown.map((session) => session.id),
      ...(told === undefined ? [] : [told.id]),
    ]),
  ]);
  const at = told === undefined ? undefined : details.get(told.id);
  const last = [topic?.last_at, at?.last_at].flatMap((time) =>
    time === undefined ? [] : [new Date(time).getTime()],
  );
  return {
    between: await betweenOf(db, place, began, spoken, seen),
    seen,
    inTeamTalk: began !== undefined && began.team_talk !== null,
    nameId,
    sessionId: named?.id ?? null,
    conversation: {
      nameId,
      sessionId: told?.id ?? null,
      topicId: topic?.id ?? null,
      place: {
        kind: topic?.kind ?? (await threadKind(db, place)) ?? at?.kind ?? "web",
        channelId: place.thread?.channelId ?? null,
        threadTs: place.thread?.threadTs ?? null,
        inSlack:
          kept?.inSlack ??
          (place.thread !== null || (await talkInSlack(db, place))),
      },
      title: told?.visible ? (at?.title ?? null) : null,
      agentId: at?.agent_id ?? topic?.agent_id ?? null,
      requestedByUserId: topic?.asker ?? at?.requested_by ?? null,
      lastAt: new Date(Math.max(...last)),
      sessions: shown.flatMap((session) => {
        const detail = details.get(session.id);
        if (detail === undefined) return [];
        return [
          {
            id: session.id,
            relation: session.relation,
            title: detail.title,
            status: publicStatus(detail.status, detail.waiting > 0),
            state: detail.state,
            agentId: detail.agent_id,
            requestedByUserId: detail.requested_by,
            waiting: detail.waiting,
          },
        ];
      }),
      threadsStay: await threadsStayBeside(db, place),
      ...(await leftElsewhere(
        db,
        place,
        topics.filter((t) => t.visible).map((t) => t.id),
        shown.map((session) => session.id),
      )),
    },
  };
}

/**
 * `readPlace` of the conversation the session is in, of which that session
 * alone is out of sight, or to be.
 */
export async function readSessionAlone(
  db: Database,
  workspaceId: string,
  sessionId: string,
  viewer: SessionViewer,
  inSlack = false,
): Promise<SeenPlace | null> {
  const place = await placeOfRef(db, workspaceId, { by: "id", id: sessionId });
  return (
    place &&
    readPlace(db, { ...place, sessionId }, viewer, {
      sessions: [{ id: sessionId, relation: "own" }],
      inSlack,
    })
  );
}

/** Whether something written outside every thread stands in Slack. */
async function talkInSlack(
  db: Database,
  { topicId }: HidingPlace,
): Promise<boolean> {
  const [row] = rowsOf<{ stands: boolean }>(
    await db.execute(
      sql`SELECT ${topicInSlack(sql`${topicId}::uuid`)} AS stands`,
    ),
  );
  return row?.stands === true;
}

/** The kind of a thread no topic is kept of; null outside Slack. */
async function threadKind(
  db: Database,
  { workspaceId, thread }: HidingPlace,
): Promise<Topic["kind"] | null> {
  if (thread === null) return null;
  const [row] = rowsOf<{ kind: string | null }>(
    await db.execute(sql`
      SELECT ${channelKindOf(sql`at`)} AS kind FROM (
        SELECT ${workspaceId}::uuid AS workspace_id,
          ${thread.teamId}::text AS team_id,
          ${thread.channelId}::text AS channel_id) at`),
  );
  if (thread.channelId.startsWith("D")) return "dm";
  return row?.kind === "public_channel" ? "channel" : "private_channel";
}

/** Whose the conversation is, as its rules ask. */
export const partiesOf = (
  { between }: Pick<SeenPlace, "between">,
  channelOwners: ChannelOwners = "unknown",
): ConversationParties =>
  between.kind === "team"
    ? {
        kind: "team",
        channelOwners: between.channel === null ? null : channelOwners,
      }
    : between;
