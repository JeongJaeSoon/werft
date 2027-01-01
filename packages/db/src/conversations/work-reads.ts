import type {
  ConversationId,
  ConversationTurnId,
  SessionId,
} from "@werft-ai/contracts";
import {
  type PostPlace,
  readSources,
  sourcesOfWorks,
  type WorkReadStore,
} from "@werft-ai/platform";
import { and, eq, getTableColumns, type SQL, sql } from "drizzle-orm";
import { sessionToldTo } from "../access-control/index.ts";
import type { MemoryReaders } from "../memory/index.ts";
import type { Database } from "../queries.ts";
import {
  agentHandoffs,
  agentReleases,
  agents,
  conversations,
  sessions,
  turns,
} from "../schema.ts";
import {
  closeToldSession,
  conversationAudiences,
  type HeardBy,
  holdsUpdateWords,
  keepHeardUnknown,
  memorySince,
  personSpoke,
  type SessionAlias,
  sessionAlias,
  sessionAudiences,
  tellRunningSession,
  turnAskersOf,
  turnStopped,
  unknownlyCalled,
  updatesToldRoutine,
  updatesToldTurn,
  updateWorkClosedToGuests,
  type WordsOf,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { addTurnSources } from "./answer-posts.ts";
import { writersOfPosts } from "./post-writers.ts";

type Works = Parameters<WorkReadStore["keepForTurn"]>[1];

/**
 * Who is told of work: a conversation's turn, or a session, by what it reads
 * by an input just `queued` for it, or by the one it was `opened` with.
 */
type Told = { turnId: string } | { sessionId: string; by?: HeardBy };

/** The channels the words of the session `s` were said in; null when not known. */
export const channelsOfWork = (s: SessionAlias) => sql`
  CASE WHEN NOT ${s}.closed_to_guests OR ${s}.told_channel_ids IS NOT NULL
    THEN ARRAY(SELECT pc.channel_id FROM conversations pc
        WHERE pc.id = ${s}.parent_conversation_id AND pc.kind = 'channel')
      || coalesce(${s}.told_channel_ids, '{}') END`;

/**
 * Kept once for each work, with every channel it was ever told from, and
 * whether the work holds a package update's words as it is told: `ofUpdate`
 * where that was asked already.
 */
async function keep(
  tx: Database,
  reader: Told,
  works: readonly (Pick<Works[number], "id" | "channels" | "statusOnly"> & {
    ofUpdate?: true;
  })[],
): Promise<void> {
  if (works.length === 0) return;
  const [column, id] =
    "turnId" in reader
      ? [sql`turn_id`, reader.turnId]
      : [sql`session_id`, reader.sessionId];
  const rows = works.map(
    (work) =>
      sql`(${work.id}::uuid, ${
        work.channels === null ? null : sql.param([...work.channels])
      }::text[], ${work.statusOnly !== true}::boolean,
        ${work.ofUpdate === true}::boolean)`,
  );
  // Of an update, its words are told only where the work holds them itself.
  await tx.execute(sql`
    INSERT INTO agent_work_reads AS r
      (${column}, work_id, channel_ids, of_update, told_words)
    SELECT ${id}::uuid, told.id, told.channels, judged.of_update,
      told.words AND (told.known OR NOT judged.of_update
        OR ${holdsUpdateWords(sql`told.id`)})
    FROM (VALUES ${sql.join(rows, sql`, `)})
      AS told(id, channels, words, known)
    CROSS JOIN LATERAL (SELECT told.known
      OR ${updateWorkClosedToGuests(sql`told.id`)} AS of_update) judged
    ON CONFLICT (${column}, work_id) WHERE ${column} IS NOT NULL
    DO UPDATE SET of_update = r.of_update IS TRUE OR EXCLUDED.of_update,
      told_words = EXCLUDED.told_words
        OR (r.told_words AND r.of_update IS NOT FALSE),
      channel_ids = CASE
      WHEN r.channel_ids IS NOT NULL AND EXCLUDED.channel_ids IS NOT NULL
      THEN ARRAY(SELECT DISTINCT unnest(r.channel_ids || EXCLUDED.channel_ids))
      END`);
}

/** The channel a conversation is in; null for a DM. */
async function channelOf(tx: Database, id: string): Promise<string | null> {
  const [row] = await tx
    .select({ channelId: conversations.channelId })
    .from(conversations)
    .where(eq(conversations.id, id as ConversationId));
  return row?.channelId ?? null;
}

type HeldUpdate = { id: string; channels: string[] | null; words: boolean };

/**
 * The package updates the words of `from` hold: those of its sessions, asked
 * now, and those its conversation turns and routines were told of.
 */
export async function updatesHeld(
  tx: Database,
  from: WordsOf,
): Promise<HeldUpdate[]> {
  const turnIds = from.turns ?? [];
  const routineIds = from.routines ?? [];
  if (from.sessions.length + turnIds.length + routineIds.length === 0) {
    return [];
  }
  const s = sessionAlias("s");
  return rowsOf<HeldUpdate>(
    await tx.execute(sql`
      WITH told AS (
        SELECT ${s}.id, ${channelsOfWork(s)} AS channels,
          ${holdsUpdateWords(sql`${s}.id`)} AS words
        FROM sessions ${s}
        WHERE ${s}.id IN (SELECT said.id::uuid FROM jsonb_array_elements_text(
            ${JSON.stringify(from.sessions)}::jsonb) AS said(id))
          AND ${updateWorkClosedToGuests(sql`${s}.id`)}
        UNION ALL
        SELECT r.work_id, r.channel_ids, r.told_words
        FROM jsonb_array_elements_text(
          ${JSON.stringify(turnIds)}::jsonb) AS heard(id)
        CROSS JOIN LATERAL (${updatesToldTurn(sql`heard.id::uuid`)}) r
        UNION ALL
        SELECT r.work_id, r.channel_ids, r.told_words
        FROM jsonb_array_elements_text(
          ${JSON.stringify(routineIds)}::jsonb) AS named(id)
        CROSS JOIN LATERAL (${updatesToldRoutine(sql`named.id::uuid`)}) r)
      SELECT id, bool_or(words) AS words,
        CASE WHEN bool_and(channels IS NOT NULL) THEN ARRAY(
          SELECT DISTINCT unnest(each_one.channels) FROM told each_one
          WHERE each_one.id = told.id) END AS channels
      FROM told GROUP BY id`),
  );
}

/**
 * Whether any of the turns heard of work one not known to be a member called
 * for: itself, or in a thread an earlier turn there, whose words it goes on
 * from. A talk tells no later turn what one that heard of it said
 * (`talkMessages`).
 */
export async function anyHeardUnknown(
  tx: Database,
  turnIds: readonly string[],
): Promise<boolean> {
  if (turnIds.length === 0) return false;
  return (
    rowsOf(
      await tx.execute(sql`
        SELECT 1 FROM conversation_turns ct
        WHERE ct.id = ANY(${sql.param([...turnIds])}::uuid[])
          AND (ct.caller_unknown OR EXISTS (
            SELECT 1 FROM conversation_topics tp
            JOIN conversation_turns before ON before.topic_id = tp.id
            WHERE tp.id = ct.topic_id AND NOT tp.floor
              AND before.created_at <= ct.created_at
              AND before.caller_unknown))
        LIMIT 1`),
    ).length > 0
  );
}

/**
 * Keeps that a turn, or the turn a session is at, is given what came of work
 * one not known to be a member called for, or what a turn that heard of it said.
 */
async function hearUnknown(
  tx: Database,
  to: Told,
  from: WordsOf,
): Promise<void> {
  if (
    !(await anyHeardUnknown(tx, from.turns ?? [])) &&
    (await unknownlyCalled(tx, from.sessions)).size === 0
  ) {
    return;
  }
  if ("sessionId" in to) {
    await keepHeardUnknown(tx, to.sessionId, to.by);
    return;
  }
  await tx.execute(sql`UPDATE conversation_turns SET caller_unknown = true
    WHERE id = ${to.turnId}::uuid`);
}

/** The works whose words are told, and not how they stand alone. */
const toldOf = (works: Works): WordsOf => ({
  sessions: works.flatMap(({ id, statusOnly }) => (statusOnly ? [] : [id])),
});

/** Keeps that the words of `from` are handed to a turn or a session, as they are. */
export async function takeWords(
  tx: Database,
  to: Told,
  from: WordsOf,
): Promise<void> {
  await hearUnknown(tx, to, from);
  await takeUpdates(tx, to, from);
}

/** Of any of an update, whoever takes them is closed to guests as it is. */
export async function takeUpdates(
  tx: Database,
  to: Told,
  from: WordsOf,
): Promise<void> {
  const works = await updatesHeld(tx, from);
  if (works.length === 0) return;
  await keep(
    tx,
    to,
    works.map(({ words, ...work }) => ({
      ...work,
      ofUpdate: true,
      ...(!words && { statusOnly: true as const }),
    })),
  );
  if ("sessionId" in to) {
    await closeToldSession(tx, to.sessionId, channelsOf(works), (id) =>
      channelOf(tx, id),
    );
  }
}

/** Every channel the works were told from; null once one is not known. */
const channelsOf = (
  works: readonly Pick<Works[number], "channels">[],
): string[] | null => {
  const channels = new Set<string>();
  for (const work of works) {
    if (work.channels === null) return null;
    for (const channel of work.channels) channels.add(channel);
  }
  return [...channels];
};

/** Who wrote those of `posts` agents did (`POST_WRITERS`). */
export async function writersOf(
  tx: Database,
  workspaceId: string,
  posts: readonly Pick<PostPlace, "channelId" | "ts">[],
): Promise<Required<WordsOf>> {
  if (posts.length === 0) return { sessions: [], turns: [], routines: [] };
  const rows = rowsOf<{
    session_id: string | null;
    turn_id: string | null;
    routine_id: string | null;
  }>(
    await tx.execute(sql`
      WITH o AS (
        SELECT put.* FROM jsonb_to_recordset(${JSON.stringify(posts)}::jsonb)
          AS post("channelId" text, ts text)
        JOIN slack_outbox put ON put.channel_id = post."channelId"
          AND put.slack_ts = post.ts
        WHERE put.workspace_id = ${workspaceId}::uuid)
      ${writersOfPosts()}`),
  );
  return {
    sessions: [...new Set(rows.flatMap((row) => row.session_id ?? []))],
    turns: [...new Set(rows.flatMap((row) => row.turn_id ?? []))],
    routines: [...new Set(rows.flatMap((row) => row.routine_id ?? []))],
  };
}

type ToldIn = { channels: string[] | null };

const toldIn = async (db: Database, reads: SQL): Promise<ToldIn | null> => {
  const rows = rowsOf<ToldIn>(
    await db.execute(sql`
      SELECT r.channel_ids AS channels FROM (${reads}) r`),
  );
  return rows.length === 0 ? null : { channels: channelsOf(rows) };
};

/**
 * What a conversation turn was told of the agent's other work: the channels
 * it was said in, null when they are not all known; null for no work at all.
 */
export const worksReadBy = (db: Database, turnId: ConversationTurnId) =>
  toldIn(
    db,
    sql`SELECT * FROM agent_work_reads WHERE turn_id = ${turnId}::uuid`,
  );

/** The same of the package updates it holds the words of (`updatesToldTurn`). */
export const updatesToldTo = (db: Database, turnId: ConversationTurnId) =>
  toldIn(db, updatesToldTurn(sql`${turnId}::uuid`));

/** Whether any of `works` is of a package update closed to guests. */
async function anyOfUpdate(db: Database, works: Works): Promise<boolean> {
  if (works.length === 0) return false;
  const ids = JSON.stringify(works.map(({ id }) => id));
  const [row] = rowsOf<{ closed: boolean }>(
    await db.execute(sql`
      SELECT bool_or(${updateWorkClosedToGuests(sql`told.id::uuid`)}) AS closed
      FROM jsonb_array_elements_text(${ids}::jsonb) AS told(id)`),
  );
  return row?.closed === true;
}

/** `WorkReadStore`, by the Slack channels `readers` knows the members of. */
export function createWorkReadStoreWith(
  db: Database,
  readers: MemoryReaders,
): WorkReadStore {
  const sessionOf = async (sessionId: string) => {
    const [row] = await db
      .select({
        session: getTableColumns(sessions),
        workspaceId: agents.workspaceId,
        agentId: agents.id,
      })
      .from(sessions)
      .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
      .innerJoin(agents, eq(agents.id, agentReleases.agentId))
      .where(eq(sessions.id, sessionId));
    return row ?? null;
  };

  return {
    conversationAudiences: ({ workspaceId, agentId, conversationId }) =>
      conversationAudiences(
        db,
        conversationId,
        { workspaceId, agentId },
        readers,
      ),

    async callingTurn({ sessionId, attemptId }) {
      const calling = await sessionOf(sessionId);
      const [turn] = await db
        .select()
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, sessionId),
            eq(turns.attemptId, attemptId),
            eq(turns.status, "running"),
          ),
        );
      if (calling === null || turn === undefined) return null;
      const { session, workspaceId, agentId } = calling;
      if (await turnStopped(db, session, turn)) return null;
      const audiences = [];
      const elsewhere = [];
      const giver =
        session.handedFromSessionId === null
          ? null
          : await sessionOf(session.handedFromSessionId);
      for (const each of giver === null ? [calling] : [calling, giver]) {
        const read = await sessionAudiences(db, each.session, each, readers);
        audiences.push(...read.audiences);
        elsewhere.push(...(each === calling ? read.inSlack : read.audiences));
      }
      const [handoff] = await db
        .select({ id: agentHandoffs.id })
        .from(agentHandoffs)
        .where(eq(agentHandoffs.receiverSessionId, session.id as SessionId))
        .limit(1);
      const { askers, outside } = await turnAskersOf(db, {
        sessionId,
        sequence: turn.sequence,
        prepended: [],
      });
      return {
        workspaceId,
        agentId,
        sequence: turn.sequence,
        audiences: outside ? [{ kind: "unknown" }, ...audiences] : audiences,
        elsewhere,
        askers,
        spoken: personSpoke(turn),
        handed: handoff !== undefined,
      };
    },

    async openTo({ audiences, viewers, ...agent }, sessionId) {
      const [open] = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            eq(sessions.id, sessionId as SessionId),
            sessionToldTo(db, agent, audiences, viewers),
          ),
        );
      return open !== undefined;
    },

    keepForTurn(turnId, works) {
      return db.transaction(async (tx) => {
        // Held against the turn's end, as a channel read is.
        const running = rowsOf(
          await tx.execute(sql`
            SELECT 1 FROM conversation_turns
            WHERE id = ${turnId}::uuid AND state = 'running'
            FOR NO KEY UPDATE`),
        );
        if (running.length === 0) return false;
        await keep(tx, { turnId }, works);
        await hearUnknown(tx, { turnId }, toldOf(works));
        return true;
      });
    },

    keepForSession(call, works) {
      return db.transaction(async (tx) => {
        const turnRowId = await tellRunningSession(
          tx,
          call,
          {
            channels: channelsOf(works),
            closed: await anyOfUpdate(tx, works),
            staysPrivate: works.some(({ staysPrivate }) => staysPrivate),
          },
          (id) => channelOf(tx, id),
        );
        if (turnRowId === null) return false;
        const { sessionId } = call;
        await keep(tx, { sessionId }, works);
        await hearUnknown(tx, { sessionId }, toldOf(works));
        const { keys, cut } = sourcesOfWorks(works);
        if (keys.length > 0 || cut) {
          await addTurnSources(
            tx,
            { sessionId, turnRowId },
            readSources(keys),
            cut,
          );
        }
        return true;
      });
    },

    tellOfRoutines: (call, { channels, closed }) =>
      db.transaction(async (tx) => {
        const turnRowId = await tellRunningSession(
          tx,
          call,
          // What `takeWords` hands it closes it, where that is any.
          { channels, closed: false, staysPrivate: false },
          (id) => channelOf(tx, id),
        );
        if (turnRowId === null) return false;
        const { sessionId } = call;
        await takeWords(
          tx,
          { sessionId },
          { sessions: [], routines: [...closed] },
        );
        return true;
      }),

    keepHeard: (call, { turnIds, sessionIds }) =>
      db.transaction(async (tx) => {
        const turnRowId = await tellRunningSession(
          tx,
          call,
          // As of the routines above.
          { channels: [], closed: false, staysPrivate: false },
          (id) => channelOf(tx, id),
        );
        if (turnRowId === null) return false;
        const { sessionId } = call;
        await takeWords(
          tx,
          { sessionId },
          { sessions: sessionIds, turns: turnIds },
        );
        return true;
      }),

    async updateNotSaved({ sessionId, attemptId }) {
      const [turn] = await db
        .select({ sequence: turns.sequence })
        .from(turns)
        .where(
          and(
            eq(turns.sessionId, sessionId),
            eq(turns.attemptId, attemptId),
            eq(turns.status, "running"),
          ),
        );
      if (turn === undefined) return false;
      const memory = await memorySince(db, sessionId, turn.sequence, readers);
      return memory.saving === "update";
    },
  };
}
