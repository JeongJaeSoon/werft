import {
  type MemoryAccess,
  requesterKindSchema,
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { type MemoryTurnPlace, turnMemoryAccess } from "@werft-ai/platform";
import { and, eq, isNotNull, isNull, lt, type SQL, sql } from "drizzle-orm";
import { behindPrivateChannel, readScope } from "../access-control/index.ts";
import { agentIdOfRelease, memoryLevelsOf } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { askedInsideAgent, turnRequestersOf } from "./attempt-requesters.ts";
import { nextTurnOf } from "./next-turn.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

/** `MemoryTurnPlace.turnOrigin` of the session's turn at `sequence`. */
const turnOriginOf = (sessionId: SQL, sequence: SQL) =>
  sql<MemoryTurnPlace["turnOrigin"]>`CASE WHEN EXISTS (SELECT 1 FROM turns o
    WHERE o.session_id = ${sessionId} AND o.sequence <= ${sequence}
      AND o.slack_message->>'channel_id' LIKE 'D%')
    THEN 'direct_message' ELSE 'other' END`;

/**
 * Whether a session the forked `session` came from, or that one from, is
 * behind a private channel's door now or handed out a turn below read-write
 * up to the checkpoint that was copied: what such a turn let in is in the
 * fork's transcript. Every turn of a source whose checkpoint names none
 * counts.
 */
const sourceBelowReadWrite = (sessionId: string) => sql`EXISTS (
  WITH RECURSIVE source(id, revision) AS (
    SELECT forked_from_session_id, forked_from_revision FROM sessions
    WHERE id = ${sessionId}
    UNION
    SELECT s.forked_from_session_id, s.forked_from_revision
    FROM source JOIN sessions s ON s.id = source.id
  )
  SELECT 1 FROM source JOIN ${sessions} ON ${sessions.id} = source.id
  WHERE ${behindPrivateChannel}
  UNION ALL
  SELECT 1 FROM source JOIN turns e ON e.session_id = source.id
  WHERE e.started_at IS NOT NULL
    AND e.memory_access IS DISTINCT FROM 'read_write'
    AND e.sequence <= COALESCE((SELECT c.sequence FROM checkpoints cp
      JOIN turns c ON c.id = cp.turn_id
      WHERE cp.session_id = source.id AND cp.revision = source.revision),
      e.sequence))`;

/**
 * What a memory harvest reads of the turn that ends it: how the turn was
 * judged and its sources, the attempt it was handed to, whether
 * that attempt was handed the folder and whether its session has handed a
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

/** Records that the attempt was handed its agent's memory folder; the first time stays. */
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

export async function markMemoryMounted(db: Database, attemptId: string) {
  await db
    .update(attempts)
    .set({ memoryMountedAt: sql`now()` })
    .where(and(eq(attempts.id, attemptId), isNull(attempts.memoryMountedAt)));
}

/**
 * Whose memory folder a session's attempts mount, and the agent's setting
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

const SCOPES: readonly string[] = SESSION_SHARE_SCOPE_VALUES;

/** What says, now, who reads where a session's answers land. */
export type MemoryReaders = Pick<SessionPlaceParticipation, "companyOnly">;

/**
 * `memoryAccessNow` of the turn an attempt takes next, before it is handed
 * out: the folder an attempt lays out goes ahead of its first turn. Off when
 * nothing waits.
 */
export async function memoryAccessOfNext(
  db: Database,
  sessionId: string,
  readers: MemoryReaders,
): Promise<MemoryAccess> {
  const next = await nextTurnOf(db, sessionId);
  return next === null ? "off" : memoryAccessNow(db, next, readers);
}

/** `memoryAccessNow` of a turn already handed out, as it stands since. */
export async function memoryAccessSince(
  db: Database,
  sessionId: string,
  sequence: number,
  readers: MemoryReaders,
): Promise<MemoryAccess> {
  const [handed] = await db
    .select({ session: sessions, turn: turns })
    .from(turns)
    .innerJoin(sessions, eq(sessions.id, turns.sessionId))
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  return handed === undefined
    ? "off"
    : memoryAccessNow(db, { ...handed, prepended: null }, readers);
}

/**
 * How the agent's memory folder reaches a turn now, judged on what the
 * session and the turn say of its place: when it is handed out, and again
 * when it hands files in. A session with no agent or workspace has no folder.
 */
export async function memoryAccessNow(
  tx: Database,
  input: {
    session: typeof sessions.$inferSelect;
    turn: typeof turns.$inferSelect;
    /** The cut-off turn whose input it is about to be delivered with. */
    prepended: number | null;
  },
  readers: MemoryReaders,
): Promise<MemoryAccess> {
  const { session, turn } = input;
  if (session.workspaceId === null || session.agentReleaseId === null) {
    return "off";
  }
  // Work another agent handed it is answered where the receiver's memory was
  // never judged against the readers.
  if (session.handedByAgentId !== null) return "off";
  const [row] = rowsOf<{
    agent_id: string | null;
    agent_access: MemoryAccess | null;
    ceiling: MemoryAccess;
    scope: string | null;
    behind: boolean;
    turn_origin: MemoryTurnPlace["turnOrigin"];
    earlier_below: boolean;
  }>(
    await tx.execute(sql`
      SELECT handed.agent_id,
        ${memoryLevelsOf(sql`handed.agent_id`, session.workspaceId)},
        (SELECT ${readScope(sql`${sessions}`)} FROM ${sessions}
          WHERE ${sessions.id} = ${session.id}) AS scope,
        (SELECT ${behindPrivateChannel} FROM ${sessions}
          WHERE ${sessions.id} = ${session.id}) AS behind,
        ${turnOriginOf(sql`${session.id}`, sql`${turn.sequence}`)} AS turn_origin,
        EXISTS (SELECT 1 FROM turns e
          WHERE e.session_id = ${session.id} AND e.id <> ${turn.id}
            AND e.started_at IS NOT NULL
            AND e.memory_access IS DISTINCT FROM 'read_write')
          OR ${sourceBelowReadWrite(session.id)} AS earlier_below
      FROM (SELECT ${agentIdOfRelease(session.agentReleaseId)} AS agent_id) handed`),
  );
  if (!row || row.agent_id === null || row.agent_access === null) return "off";
  const shared = row.scope ?? "workspace";
  // The door the session is read through, as every read of it judges.
  const scope =
    shared === "workspace" && row.behind ? "private_channel" : shared;
  const agent = { workspaceId: session.workspaceId, agentId: row.agent_id };
  const asked = await turnRequestersOf(tx, {
    sessionId: session.id,
    sequence: turn.sequence,
    prepended: input.prepended,
  });
  // Someone may have answered an earlier turn after it was judged.
  const earlier = await tx
    .select({
      id: turns.id,
      requesterKind: turns.requesterKind,
      requesterId: turns.requesterId,
      requesterAuth: turns.requesterAuth,
    })
    .from(turns)
    .where(
      and(
        eq(turns.sessionId, session.id),
        lt(turns.sequence, turn.sequence),
        isNotNull(turns.startedAt),
      ),
    );
  return turnMemoryAccess({
    agentAccess: row.agent_access,
    ceiling: row.ceiling,
    scope: SCOPES.includes(scope) ? (scope as SessionShareScope) : "unknown",
    requesterKind:
      requesterKindSchema.safeParse(turn.requesterKind).data ?? "unknown",
    slackUserKind:
      asked
        .map((one) => one.kind)
        .find((kind) => kind !== null && kind !== "member") ?? null,
    companyOnly: await readers.companyOnly(tx, {
      sessionId: session.id,
      agentId: row.agent_id,
      parentConversationId: session.parentConversationId,
    }),
    askedInside: await askedInsideAgent(tx, agent, asked),
    turnOrigin: row.turn_origin,
    preview: session.preview,
    conversation: false,
    earlierBelowReadWrite:
      row.earlier_below ||
      (earlier.length > 0 && !(await askedInsideAgent(tx, agent, earlier))),
  });
}
