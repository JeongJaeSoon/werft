import type {
  ConversationId,
  ConversationTurnId,
  SessionId,
} from "@werft-ai/contracts";
import {
  readSources,
  sourcesOfWorks,
  type WorkReadStore,
} from "@werft-ai/platform";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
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
  conversationAudiences,
  sessionAudiences,
  tellRunningSession,
  turnAskersOf,
  turnStopped,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { addTurnSources } from "./answer-posts.ts";

type Works = Parameters<WorkReadStore["keepForTurn"]>[1];

/** Kept once for each work, with every channel it was ever told from. */
async function keep(
  tx: Database,
  reader: { turnId: string } | { sessionId: string },
  works: Works,
): Promise<void> {
  if (works.length === 0) return;
  const [column, id] =
    "turnId" in reader
      ? [sql`turn_id`, reader.turnId]
      : [sql`session_id`, reader.sessionId];
  const rows = works.map(
    (work) =>
      sql`(${id}::uuid, ${work.id}::uuid, ${
        work.channels === null ? null : sql.param([...work.channels])
      }::text[])`,
  );
  await tx.execute(sql`
    INSERT INTO agent_work_reads AS r (${column}, work_id, channel_ids)
    VALUES ${sql.join(rows, sql`, `)}
    ON CONFLICT (${column}, work_id) WHERE ${column} IS NOT NULL
    DO UPDATE SET channel_ids = CASE
      WHEN r.channel_ids IS NOT NULL AND EXCLUDED.channel_ids IS NOT NULL
      THEN ARRAY(SELECT DISTINCT unnest(r.channel_ids || EXCLUDED.channel_ids))
      END`);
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

/**
 * What a conversation turn was told of the agent's other work: the channels
 * it was said in, null when they are not all known; null for no work at all.
 */
export async function worksReadBy(
  db: Database,
  turnId: ConversationTurnId,
): Promise<{ channels: string[] | null } | null> {
  const rows = rowsOf<{ id: string; channels: string[] | null }>(
    await db.execute(sql`
      SELECT work_id AS id, channel_ids AS channels FROM agent_work_reads
      WHERE turn_id = ${turnId}::uuid`),
  );
  return rows.length === 0 ? null : { channels: channelsOf(rows) };
}

const tell = (
  tx: Database,
  call: Parameters<typeof tellRunningSession>[1],
  told: Parameters<typeof tellRunningSession>[2],
) =>
  tellRunningSession(tx, call, told, async (id) => {
    const [row] = await tx
      .select({ channelId: conversations.channelId })
      .from(conversations)
      .where(eq(conversations.id, id as ConversationId));
    return row?.channelId ?? null;
  });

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
        prepended: null,
      });
      return {
        workspaceId,
        agentId,
        sequence: turn.sequence,
        audiences: outside ? [{ kind: "unknown" }, ...audiences] : audiences,
        elsewhere,
        askers,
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
            FOR SHARE`),
        );
        if (running.length === 0) return false;
        await keep(tx, { turnId }, works);
        return true;
      });
    },

    keepForSession(call, works) {
      return db.transaction(async (tx) => {
        const turnRowId = await tell(tx, call, {
          channels: channelsOf(works),
          staysPrivate: works.some(({ staysPrivate }) => staysPrivate),
        });
        if (turnRowId === null) return false;
        const { sessionId } = call;
        await keep(tx, { sessionId }, works);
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

    tellOfChannels: (call, channels) =>
      db.transaction(
        async (tx) =>
          (await tell(tx, call, { channels, staysPrivate: false })) !== null,
      ),
  };
}
