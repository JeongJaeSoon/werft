import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  DM_THREAD_GROUP_VALUES,
  ENDED_ADMISSION_STATES,
  SESSION_COUNT_EXACT_UP_TO,
  type SessionId,
} from "@werft-ai/contracts";
import {
  IN_FLIGHT_STATUSES,
  type SessionViewer,
  type TeamTalkEntry,
  type TeamTalkReadStore,
  type TeamThreadRow,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  conversationSeenBy,
  insideAgent,
  sessionVisibleTo,
  shownName,
} from "../access-control/index.ts";
import { decodeRankedCursor, encodeRankedCursor } from "../cursors.ts";
import type { Database } from "../queries.ts";
import {
  fromSessions,
  publicStatusOfSessionIs,
  sessionAlias,
  sessionCleanedUp,
  upInBackground,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { servedTitle } from "./deleted-sources.ts";
import {
  iso,
  microsOf,
  shownTopic,
  shownWebMessage,
} from "./direct-message-reads.ts";
import {
  createPostgresDmTalkReadStore,
  type ThreadWork,
  threadSession,
  workStands,
} from "./dm-talk-reads.ts";
import { topicHidden } from "./hidden-conversations.ts";

type ThreadsInput = Parameters<TeamTalkReadStore["threads"]>[0];

const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/** The `sessions` row read is one `viewer` sees, and no owner hid it. */
const shownTo = (db: Database, viewer: SessionViewer) =>
  sql`${sessionVisibleTo(db, viewer)}
    AND NOT ${sessionCleanedUp(sql`${sessionAlias("sessions")}.id`)}`;

/**
 * The work that may be listed, before anyone's sight of it is asked: ranked
 * and dated by what each row holds, so that sight, which costs far more, is
 * asked in the list's order and no further than the page or the count goes.
 */
const candidates = (db: Database, input: ThreadsInput) => {
  const s = sessionAlias("sessions");
  const { viewer } = input;
  const seen = conversationSeenBy(
    {
      userId: viewer.userId,
      agentIds: viewer.agentIds,
      presentIn: viewer.apiKeyId === null ? (viewer.privateChannels ?? []) : [],
      ...(viewer.guest && { guest: viewer.guest }),
    },
    sql`c`,
  );
  const ofTalk =
    input.conversationId === null
      ? sql``
      : sql`SELECT tp.session_id, tp.id, NULL::text
          FROM conversation_topics tp
          WHERE ${shownTopic({ workspaceId: input.workspaceId, conversationId: input.conversationId })}
            AND NOT tp.floor AND tp.session_id IS NOT NULL
          UNION ALL`;
  return sql`candidates AS MATERIALIZED (
      SELECT ${s}.id, place.topic_id, place.channel_id,
        ${microsOf(sql`${s}.updated_at`)} AS us,
        CASE WHEN ${s}.id = ANY(${uuids(input.waitingOn)}) THEN 0
          WHEN ${s}.status IN (${sqlLiterals(["queued", ...IN_FLIGHT_STATUSES])})
            OR ${publicStatusOfSessionIs(db, "needs_input")}
            OR ${upInBackground(s)} THEN 1
          WHEN ${s}.admission_state IN (${sqlLiterals(ENDED_ADMISSION_STATES)}) THEN 3
          ELSE 2 END AS rank
      ${fromSessions("sessions")} JOIN (
        ${ofTalk}
        SELECT asked.id, NULL::uuid, c.channel_id
        FROM conversations c
        JOIN sessions asked ON asked.owner_id = ${input.workspaceId}
          AND asked.parent_conversation_id = c.id
        JOIN agent_releases r ON r.id = asked.agent_release_id
          AND r.agent_id = c.agent_id
        WHERE c.workspace_id = ${input.workspaceId}::uuid
          AND c.agent_id = ${input.agentId}::uuid
          AND c.kind = 'channel' AND ${seen}
      ) place (session_id, topic_id, channel_id) ON place.session_id = ${s}.id)`;
};

/** Of these teams, those whose talk with the agent shows a message. */
export async function teamsTalkedWith(
  db: Database,
  agentId: string,
  teamIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const rows = rowsOf<{ team_id: string }>(
    await db.execute(sql`
      SELECT c.managing_team_id AS team_id FROM conversations c
      WHERE c.agent_id = ${agentId}::uuid AND c.kind = 'team'
        AND c.managing_team_id = ANY(${uuids(teamIds)})
        AND EXISTS (SELECT 1 FROM conversation_topics tp
          JOIN conversation_inputs i ON i.topic_id = tp.id
          WHERE tp.conversation_id = c.id AND NOT ${topicHidden("tp")}
            AND i.client_message_id IS NOT NULL AND ${shownWebMessage})`),
  );
  return new Set(rows.map((row) => row.team_id));
}

export function createPostgresTeamTalkReadStore(
  db: Database,
): TeamTalkReadStore {
  const talks = createPostgresDmTalkReadStore(db);
  return {
    async teamTalk({ workspaceId, agentId, userId }) {
      const [row] = rowsOf<{
        id: string;
        name: string;
        conversation_id: ConversationId | null;
        topic_id: ConversationTopicId | null;
        inside: boolean;
      }>(
        await db.execute(sql`
          SELECT mt.id, mt.name, c.id AS conversation_id, tp.id AS topic_id,
            ${insideAgent(db, workspaceId, sql`${userId}::uuid`, sql`a.id`)} AS inside
          FROM agents a JOIN member_teams mt ON mt.id = a.managing_team_id
          LEFT JOIN conversations c ON c.agent_id = a.id AND c.kind = 'team'
            AND c.managing_team_id = a.managing_team_id
          LEFT JOIN conversation_topics tp ON tp.conversation_id = c.id
            AND tp.floor
          WHERE a.workspace_id = ${workspaceId}::uuid
            AND a.id = ${agentId}::uuid AND a.deleted_at IS NULL
            -- The assistant's team is a name alone: no one is in it.
            AND a.kind <> 'assistant'`),
      );
      return row === undefined
        ? null
        : {
            team: { id: row.id, name: row.name },
            conversationId: row.conversation_id,
            topicId: row.topic_id,
            inside: row.inside,
          };
    },

    async talk(input) {
      const { items, open, nextCursor } = await talks.talk(input);
      const messages = items.flatMap((item) =>
        item.kind === "message" ? [item] : [],
      );
      const authors = new Map(
        messages.length === 0
          ? []
          : rowsOf<{
              id: ConversationInputId;
              user_id: string;
              name: string | null;
            }>(
              await db.execute(sql`
                SELECT i.id, i.requester_id AS user_id, u.display_name AS name
                FROM conversation_inputs i
                LEFT JOIN users u ON u.id::text = i.requester_id
                WHERE i.requester_kind = 'user' AND i.id = ANY(${uuids(
                  messages.flatMap(({ id }) => (id === null ? [] : [id])),
                )})`),
            ).map((row) => [row.id, { id: row.user_id, name: row.name }]),
      );
      const threads = messages.flatMap((message) => message.threads);
      const sessionOf = new Map(
        threads.length === 0
          ? []
          : rowsOf<{ topic_id: ConversationTopicId; session_id: SessionId }>(
              await db.execute(sql`
                SELECT tp.id AS topic_id, sessions.id AS session_id
                ${fromSessions("sessions")}
                JOIN conversation_topics tp ON tp.session_id = sessions.id
                WHERE tp.id = ANY(${uuids(threads.map((thread) => thread.topic_id))})
                  AND ${shownTo(db, input.viewer)}`),
            ).map((row) => [row.topic_id, row.session_id]),
      );
      return {
        open,
        nextCursor,
        items: items.flatMap((item): TeamTalkEntry[] => {
          if (item.kind === "routine") return [];
          if (item.kind !== "message") return [item];
          const author = item.id === null ? undefined : authors.get(item.id);
          if (item.id === null || author === undefined) return [];
          return [
            {
              ...item,
              id: item.id,
              author,
              threads: item.threads.flatMap(({ topic_id }) => {
                const session_id = sessionOf.get(topic_id);
                return session_id === undefined
                  ? []
                  : [{ topic_id, session_id }];
              }),
            },
          ];
        }),
      };
    },

    async threads(input) {
      const cursor = input.cursor ? decodeRankedCursor(input.cursor) : null;
      const group =
        input.group === undefined
          ? null
          : DM_THREAD_GROUP_VALUES.indexOf(input.group);
      // OFFSET 0 keeps sight asked row by row, as the rows come.
      const seen = sql`CROSS JOIN LATERAL (SELECT 1
        ${fromSessions("sessions")}
        WHERE sessions.id = listed.id AND ${shownTo(db, input.viewer)}
        OFFSET 0) shown`;
      return withoutJit(db, async (tx) => {
        const rows = rowsOf<
          {
            id: SessionId;
            topic_id: ConversationTopicId | null;
            channel_id: string | null;
            rank: number;
            us: string;
            created_at: Date | string;
            updated_at: Date | string;
            asked_by: string | null;
            asked_by_name: string | null;
          } & ThreadWork
        >(
          await tx.execute(sql`
            WITH ${candidates(db, input)}, page AS MATERIALIZED (
              SELECT listed.* FROM (
                SELECT * FROM candidates
                WHERE ${group === null ? sql`true` : sql`rank = ${group}::int`}
                  ${
                    cursor === null
                      ? sql``
                      : sql`AND (rank > ${cursor.rank}::int OR (rank = ${cursor.rank}::int
                          AND (us, id) < (${cursor.us}::numeric, ${cursor.id}::uuid)))`
                  }
                ORDER BY rank, us DESC, id DESC OFFSET 0) listed
              ${seen}
              ORDER BY listed.rank, listed.us DESC, listed.id DESC
              LIMIT ${input.limit + 1}
            )
            SELECT page.id, page.topic_id, page.channel_id, page.rank,
              page.us::text AS us, sessions.id AS session_id,
              sessions.status, sessions.created_at, sessions.updated_at,
              asker.id AS asked_by,
              ${shownName({ displayName: sql`asker.display_name`, email: sql`asker.email`, formerEmail: sql`asker.former_email` })} AS asked_by_name,
              ${servedTitle("sessions", { db, viewer: input.viewer })} AS title,
              ${workStands(db)}
            ${fromSessions("sessions")} JOIN page ON page.id = sessions.id
            LEFT JOIN users asker ON asker.id = sessions.created_by_user_id
            ORDER BY page.rank, page.us DESC, page.id DESC`),
        );
        const [counts] = rowsOf<{
          waiting: number;
          working: number;
          resting: number;
          ended: number;
        }>(
          await tx.execute(sql`
            WITH ${candidates(db, input)}, counted AS (
              SELECT listed.rank FROM candidates listed ${seen}
              WHERE listed.rank < 2
              UNION ALL
              SELECT rest.rank FROM (
                SELECT listed.rank FROM (
                  SELECT * FROM candidates WHERE rank >= 2
                  ORDER BY rank OFFSET 0) listed
                ${seen}
                ORDER BY listed.rank
                LIMIT ${SESSION_COUNT_EXACT_UP_TO + 1}) rest
            )
            SELECT count(*) FILTER (WHERE rank = 0)::int AS waiting,
              count(*) FILTER (WHERE rank = 1)::int AS working,
              count(*) FILTER (WHERE rank = 2)::int AS resting,
              count(*) FILTER (WHERE rank = 3)::int AS ended
            FROM counted`),
        );
        const page = rows.slice(0, input.limit);
        const last = page[page.length - 1];
        return {
          items: page.flatMap((row): TeamThreadRow[] => {
            const session = threadSession(row);
            const place: TeamThreadRow["place"] | null =
              row.topic_id !== null
                ? { kind: "talk", topic_id: row.topic_id }
                : row.channel_id !== null
                  ? { kind: "channel", id: row.channel_id }
                  : null;
            if (session === null || place === null) return [];
            return [
              {
                session,
                group: DM_THREAD_GROUP_VALUES[row.rank] ?? "resting",
                started_at: iso(row.created_at),
                last_activity_at: iso(row.updated_at),
                asked_by:
                  row.asked_by === null
                    ? null
                    : { id: row.asked_by, name: row.asked_by_name },
                place,
              },
            ];
          }),
          counts: counts ?? { waiting: 0, working: 0, resting: 0, ended: 0 },
          nextCursor:
            rows.length > input.limit && last !== undefined
              ? encodeRankedCursor({
                  rank: last.rank,
                  us: last.us,
                  id: last.id,
                })
              : null,
        };
      });
    },
  };
}
