import {
  type MemoryAccess,
  memoryAccessSchema,
  requesterKindSchema,
} from "@werft-ai/contracts";
import {
  type DeliveredInput,
  type HeldMemoryFolder,
  MEMORY_FOLDER_DIRECTORIES,
  type MemoryFolderKey,
  type MemorySaving,
  type MemoryTurnReach,
  memoryAccessOfPlan,
  memoryPlanOf,
  memorySavingOf,
  sameMemoryFolder,
} from "@werft-ai/platform";
import { and, eq, isNull, sql } from "drizzle-orm";
import { behindPrivateChannel } from "../access-control/index.ts";
import { agentIdOfRelease, memoryLevelsOf } from "../agents/index.ts";
import {
  hiddenMemoryHandedTo,
  type MemoryReaders,
  memoryFolderKeys,
  memoryFoldersOf,
} from "../memory/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  creditedRequesterKindOf,
  outsiderBefore,
  turnVoiceKindOf,
} from "./attempt-requesters.ts";
import { sessionCleanupHid } from "./cleanup-hidden.ts";
import { conversationAudiences, sessionAudiences } from "./memory-audience.ts";
import { nextTurnOf, type QuotedWork } from "./next-turn.ts";
import { goesOnFromUpdate } from "./update-work.ts";
import { wordsFrom } from "./words-from.ts";

/** The folders of the agent's memory a turn is handed. */
export type TurnMemory = {
  access: MemoryAccess;
  read: HeldMemoryFolder[];
  /** The one of `read` it writes. */
  write: HeldMemoryFolder | null;
};

export type SessionTurnMemory = TurnMemory & {
  /** Whether its session was handed some before that this turn is not. */
  withdrawn: boolean;
  /** What it says when asked to remember something; null while memory is off. */
  saving: MemorySaving | null;
};

export const NO_MEMORY: TurnMemory = { access: "off", read: [], write: null };

/**
 * The folders a conversation's turn may read, by who reads what it answers.
 * It writes none, so what the topic took in decides nothing.
 */
export async function conversationMemory(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  conversationId: string,
  reach: Pick<
    MemoryTurnReach,
    "agentAccess" | "ceiling" | "requesterKind" | "askerKind"
  >,
  readers: MemoryReaders,
): Promise<HeldMemoryFolder[]> {
  const { read } = await heldMemoryOf(db, agent, {
    ...reach,
    audiences: await conversationAudiences(db, conversationId, agent, readers),
    preview: false,
    conversation: true,
    taken: "unknown",
    keptFromGuests: false,
  });
  return read;
}

/** The folders a plan names, with their rows. */
async function heldMemoryOf(
  db: Database,
  agent: { workspaceId: string; agentId: string },
  reach: MemoryTurnReach,
): Promise<TurnMemory> {
  const plan = memoryPlanOf(reach);
  const read = await memoryFoldersOf(db, agent, plan.read);
  const { write } = plan;
  return {
    access: memoryAccessOfPlan(plan),
    read,
    write:
      write === null
        ? null
        : (read.find(({ key }) => sameMemoryFolder(key, write)) ?? null),
  };
}

/** Up to what checkpoint `s` holds the words of `w.source_id`; null for all. */
const heldThrough = sql`CASE WHEN s.forked_from_session_id = w.source_id
  THEN s.forked_from_revision END`;

/**
 * Whose the memory and the direct messages are that the session's transcript
 * holds before `turn`: the folders its turns were handed, and of a session it
 * was forked from or carries on (`wordsFrom`) those its turns wrote, up to the
 * checkpoint a fork copied (every turn, of a checkpoint that names none).
 * `unknown` when a turn was handed the agent's one folder of before, or was
 * never judged, or a source's turn was read by people no one folder stands
 * for.
 */
async function takenIn(
  db: Database,
  turn: { sessionId: string; id: number; sequence: number },
  personUserId: string | null,
): Promise<readonly MemoryFolderKey[] | "unknown"> {
  const [row] = rowsOf<{
    unknown: boolean | null;
    folder_ids: string[] | null;
    said_in_dm: boolean;
    behind: { team: string | null; channel: string | null }[] | null;
  }>(
    await db.execute(sql`
      WITH RECURSIVE source(id, revision) AS (
        SELECT w.source_id, ${heldThrough} FROM ${wordsFrom} w
        JOIN sessions s ON s.id = w.session_id
        WHERE w.session_id = ${turn.sessionId}
        UNION
        SELECT w.source_id, ${heldThrough}
        FROM source JOIN ${wordsFrom} w ON w.session_id = source.id
        JOIN sessions s ON s.id = w.session_id
      ), took AS (
        SELECT e.memory_access AS access, e.memory_folder_ids AS folder_ids,
          e.memory_write_folder_id AS written, false AS before
        FROM turns e
        WHERE e.session_id = ${turn.sessionId} AND e.id <> ${turn.id}
          AND e.started_at IS NOT NULL
        UNION ALL
        SELECT e.memory_access, e.memory_folder_ids, e.memory_write_folder_id,
          true
        FROM source JOIN turns e ON e.session_id = source.id
        WHERE e.started_at IS NOT NULL
          AND e.sequence <= COALESCE((SELECT c.sequence FROM checkpoints cp
            JOIN turns c ON c.id = cp.turn_id
            WHERE cp.session_id = source.id AND cp.revision = source.revision),
            e.sequence)
      )
      SELECT bool_or(took.access IS NULL
          OR (took.access <> 'off' AND took.folder_ids IS NULL)
          OR (took.before AND took.written IS NULL)) AS unknown,
        (SELECT json_agg(DISTINCT held.id) FROM took t
          CROSS JOIN LATERAL unnest(t.folder_ids) AS held(id)) AS folder_ids,
        EXISTS (SELECT 1 FROM turns o
          WHERE o.session_id = ${turn.sessionId}
            AND o.sequence <= ${turn.sequence}
            AND o.slack_message->>'channel_id' LIKE 'D%') AS said_in_dm,
        (SELECT json_agg(json_build_object('team', c.team_id, 'channel', c.channel_id))
          FROM source JOIN ${sessions} ON ${sessions.id} = source.id
          LEFT JOIN conversations c ON c.id = ${sessions.parentConversationId}
          WHERE ${behindPrivateChannel}
            OR (c.kind = 'channel' AND ${sessionCleanupHid(sessions.id)})) AS behind
      FROM took`),
  );
  if (row === undefined || row.unknown === true) return "unknown";
  const ids = row.folder_ids ?? [];
  const taken = await memoryFolderKeys(db, ids);
  if (taken.length < ids.length) return "unknown";
  if (row.said_in_dm) {
    if (personUserId === null) return "unknown";
    taken.push({ kind: "person", userId: personUserId });
  }
  for (const { team, channel } of row.behind ?? []) {
    if (team === null || channel === null) return "unknown";
    taken.push({ kind: "channel", slackTeamId: team, channelId: channel });
  }
  return taken;
}

/**
 * Whether a turn of the session, or of one it was forked from, was handed
 * memory other than the folders of `read`, or a line hidden by now: its
 * transcript still lists the files.
 */
export async function handedOther(
  db: Database,
  sessionId: string,
  read: readonly string[],
): Promise<boolean> {
  const ids = JSON.stringify(read);
  const [row] = rowsOf<{ other: boolean }>(
    await db.execute(sql`
      WITH RECURSIVE source(id) AS (
        SELECT ${sessionId}::uuid
        UNION
        SELECT s.forked_from_session_id
        FROM source JOIN sessions s ON s.id = source.id
      )
      SELECT EXISTS (SELECT 1 FROM source JOIN turns e ON e.session_id = source.id
        WHERE e.started_at IS NOT NULL AND e.memory_access <> 'off'
          AND (e.memory_folder_ids IS NULL OR EXISTS (
            SELECT 1 FROM unnest(e.memory_folder_ids) AS held(id)
            WHERE NOT ${ids}::jsonb ? held.id::text)))
        OR ${hiddenMemoryHandedTo(sql`a.session_id IN (SELECT id FROM source)`)} AS other`),
  );
  return row?.other === true;
}

/**
 * Whether a turn of the session may have written memory other than the folder
 * of `folderId`: the files it left untold are then not named to one that does.
 */
export async function wroteOther(
  db: Database,
  sessionId: string,
  folderId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ other: boolean }>(
    await db.execute(sql`
      SELECT EXISTS (SELECT 1 FROM turns e
        WHERE e.session_id = ${sessionId} AND e.memory_access = 'read_write'
          AND e.memory_write_folder_id IS DISTINCT FROM ${folderId}::uuid) AS other`),
  );
  return row?.other === true;
}

/** What a turn's row keeps of its memory; nothing when it was not judged. */
export const memoryColumns = (memory: TurnMemory | null) =>
  memory === null
    ? {}
    : {
        memoryAccess: memory.access,
        memoryFolderIds: memory.read.map(({ id }) => id),
        memoryWriteFolderId: memory.write?.id ?? null,
      };

/** A turn's memory as its input says it. */
const deliveredMemory = (
  access: MemoryAccess,
  write: MemoryFolderKey | undefined,
): Pick<DeliveredInput, "memoryAccess" | "memoryFolder"> => ({
  memoryAccess: access,
  ...(write === undefined
    ? {}
    : { memoryFolder: MEMORY_FOLDER_DIRECTORIES[write.kind] }),
});

/**
 * `deliveredMemory` of a turn, by `memory` as it was just judged; of one
 * handed out before (null) as its row says. A turn an older API handed out
 * was not judged by folders, so it has none.
 */
export async function memoryHandedTo(
  db: Database,
  turn: Pick<
    typeof turns.$inferSelect,
    "memoryAccess" | "memoryFolderIds" | "memoryWriteFolderId"
  >,
  memory: TurnMemory | null,
) {
  if (memory !== null) return deliveredMemory(memory.access, memory.write?.key);
  if (turn.memoryFolderIds === null) return deliveredMemory("off", undefined);
  const written = turn.memoryWriteFolderId;
  const [key] = written === null ? [] : await memoryFolderKeys(db, [written]);
  return deliveredMemory(
    memoryAccessSchema.nullable().parse(turn.memoryAccess) ?? "off",
    key,
  );
}

/**
 * What a memory harvest reads of the turn that ends it: how the turn was
 * judged and its sources, the attempt it was handed to, whether
 * that attempt was handed memory and whether its session has handed a
 * later turn out, and its session's workspace and agent. Null when the
 * session has no such turn.
 */
export async function memoryTurnOf(
  db: Database,
  sessionId: string,
  sequence: number,
) {
  const [row] = await db
    .select({
      workspaceId: sessions.workspaceId,
      agentId: agentIdOfRelease(sessions.agentReleaseId),
      memoryAccess: turns.memoryAccess,
      folderIds: turns.memoryFolderIds,
      writeFolderId: turns.memoryWriteFolderId,
      attemptId: turns.attemptId,
      mounted: sql<boolean>`${attempts.memoryMountedAt} IS NOT NULL`,
      later: sql<boolean>`EXISTS (SELECT 1 FROM turns later
        WHERE later.session_id = ${turns.sessionId}
          AND later.sequence > ${turns.sequence}
          AND later.started_at IS NOT NULL)`,
      sources: turns.sources,
      startedAt: turns.startedAt,
      createdAt: turns.createdAt,
    })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .leftJoin(attempts, eq(attempts.id, turns.attemptId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .limit(1);
  return row ?? null;
}

/**
 * Locks the session's row, as a close does, and answers whether it is still
 * open: a closed session keeps nothing for a later attempt.
 */
export async function lockSessionUnlessClosed(
  db: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ admissionState: sessions.admissionState })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update");
  return row !== undefined && row.admissionState !== "closed";
}

/**
 * Records that the attempt was handed these folders of its agent's memory; the
 * first time stays.
 */
export async function markMemoryMounted(
  db: Database,
  attemptId: string,
  folderIds: readonly string[],
) {
  await db
    .update(attempts)
    .set({ memoryMountedAt: sql`now()`, memoryFolderIds: [...folderIds] })
    .where(and(eq(attempts.id, attemptId), isNull(attempts.memoryMountedAt)));
}

/**
 * What a turn's worker holds of the memory it is to read. The worker laid out
 * the folders it was handed as it started, and its engine keeps the index it
 * read then, so a turn that reads `other` ones is another worker's. One that
 * reads none stays with it: the worker takes the folders away. So is one after
 * a line it was handed was hidden. `none`: this worker was never handed any.
 */
export async function heldByWorker(
  db: Database,
  attemptId: string,
  memory: TurnMemory,
): Promise<"same" | "other" | "none"> {
  const [attempt] = await db
    .select({
      mountedAt: attempts.memoryMountedAt,
      folderIds: attempts.memoryFolderIds,
      hidden: sql<boolean>`${hiddenMemoryHandedTo(sql`a.id = ${attemptId}`)}`,
    })
    .from(attempts)
    .where(eq(attempts.id, attemptId));
  if (attempt === undefined || attempt.mountedAt === null) return "none";
  if (memory.read.length === 0) return "same";
  // Null: handed the one folder of before, by a release that knew no others.
  if (attempt.folderIds === null || attempt.hidden) return "other";
  const held = new Set(attempt.folderIds);
  return held.size === memory.read.length &&
    memory.read.every(({ id }) => held.has(id))
    ? "same"
    : "other";
}

/**
 * Whose memory a session's attempts are handed, and the agent's setting
 * beside the workspace ceiling. Null when the session, its workspace or its
 * agent is not there.
 */
export async function memorySessionOf(db: Database, sessionId: string) {
  const [row] = rowsOf<{
    workspace_id: string | null;
    agent_id: string | null;
    agent_access: MemoryAccess | null;
    ceiling: MemoryAccess;
  }>(
    await db.execute(sql`
      SELECT s.workspace_id,
        ${agentIdOfRelease(sql`s.agent_release_id`)} AS agent_id,
        ${memoryLevelsOf(agentIdOfRelease(sql`s.agent_release_id`), sql`s.workspace_id`)}
      FROM ${sessions} s
      WHERE s.id = ${sessionId}`),
  );
  if (
    !row ||
    row.workspace_id === null ||
    row.agent_id === null ||
    row.agent_access === null
  ) {
    return null;
  }
  return {
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    agentAccess: row.agent_access,
    ceiling: row.ceiling,
  };
}

/**
 * `memoryNow` of the turn an attempt takes next, before it is handed out: what
 * an attempt lays out goes ahead of its first turn. Nothing when nothing
 * waits.
 */
export async function memoryOfNext(
  db: Database,
  sessionId: string,
  readers: MemoryReaders,
): Promise<TurnMemory> {
  const next = await nextTurnOf(db, sessionId);
  return next === null ? NO_MEMORY : memoryNow(db, next, readers);
}

/** `memoryNow` of a turn already handed out, as it stands since. */
export async function memorySince(
  db: Database,
  sessionId: string,
  sequence: number,
  readers: MemoryReaders,
): Promise<TurnMemory & Pick<SessionTurnMemory, "saving">> {
  const [handed] = await db
    .select({ session: sessions, turn: turns })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return handed === undefined
    ? { ...NO_MEMORY, saving: null }
    : memoryNow(db, { ...handed, prepended: [], quoted: null }, readers);
}

/**
 * The folders of the agent's memory for a turn now, by who reads what it
 * answers: when it is handed out, and again when it hands files in. A session
 * with no agent or workspace has none.
 */
export async function memoryNow(
  tx: Database,
  input: {
    session: typeof sessions.$inferSelect;
    turn: typeof turns.$inferSelect;
    /** The turns before it whose input it is about to be delivered with. */
    prepended: readonly number[];
    /** The work whose requests it is about to be told of. */
    quoted: QuotedWork | null;
  },
  readers: MemoryReaders,
): Promise<SessionTurnMemory> {
  const { session, turn } = input;
  const of = await memorySessionOf(tx, session.id);
  if (of === null || of.agentAccess === "off" || of.ceiling === "off") {
    return {
      ...NO_MEMORY,
      withdrawn: await handedOther(tx, session.id, []),
      saving: null,
    };
  }
  // Work another agent handed on is read by those of the agent that handed it,
  // whom this one's folders were never judged against.
  if (session.handedByAgentId !== null) {
    return {
      ...NO_MEMORY,
      withdrawn: await handedOther(tx, session.id, []),
      saving: "nowhere",
    };
  }
  const agent = { workspaceId: of.workspaceId, agentId: of.agentId };
  const { audiences, personUserId } = await sessionAudiences(
    tx,
    session,
    agent,
    readers,
  );
  // What someone from outside said in the session before is not written down
  // for members: only a folder that is theirs too takes it.
  const membersOnly =
    audiences.some(({ kind }) => kind !== "shared_channel") &&
    (await outsiderBefore(tx, session.id, turn.sequence));
  const reach: MemoryTurnReach = {
    agentAccess: of.agentAccess,
    ceiling: of.ceiling,
    audiences,
    requesterKind:
      requesterKindSchema.safeParse(turn.requesterKind).data ?? "unknown",
    askerKind: await turnVoiceKindOf(tx, of.workspaceId, {
      sessionId: session.id,
      sequence: turn.sequence,
      prepended: input.prepended,
      quoted: input.quoted,
    }),
    preview: session.preview,
    conversation: false,
    taken: membersOnly ? "unknown" : await takenIn(tx, turn, personUserId),
    keptFromGuests: await goesOnFromUpdate(tx, session.id),
  };
  const memory = await heldMemoryOf(tx, agent, reach);
  return {
    ...memory,
    saving: memorySavingOf(
      reach,
      await creditedRequesterKindOf(tx, of.workspaceId, turn),
    ),
    withdrawn: await handedOther(
      tx,
      session.id,
      memory.read.map(({ id }) => id),
    ),
  };
}
