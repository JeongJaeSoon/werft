import {
  type MemoryAccess,
  requesterKindSchema,
  SESSION_SHARE_SCOPE_VALUES,
  type SessionShareScope,
} from "@werft-ai/contracts";
import { type MemoryTurnPlace, turnMemoryAccess } from "@werft-ai/platform";
import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import { agentIdOfRelease, memoryLevelsOf } from "../agents/index.ts";
import type { Database } from "../queries.ts";
import { attempts, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { requesterSlackKindOf } from "./attempt-requesters.ts";
import type { SessionPlaceParticipation } from "./workspace-mcp-egress.ts";

/** `MemoryTurnPlace.turnOrigin` of the session's turn at `sequence`. */
const turnOriginOf = (sessionId: SQL, sequence: SQL) =>
  sql<MemoryTurnPlace["turnOrigin"]>`CASE WHEN EXISTS (SELECT 1 FROM turns o
    WHERE o.session_id = ${sessionId} AND o.sequence <= ${sequence}
      AND o.slack_message->>'channel_id' LIKE 'D%')
    THEN 'direct_message' ELSE 'other' END`;

/**
 * What a memory harvest reads of the turn that ends it: how the turn was
 * judged, its origin and its sources, the attempt it was handed to, whether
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
      turnOrigin: turnOriginOf(sql`${turns.sessionId}`, sql`${turns.sequence}`),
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

/**
 * How the agent's memory folder reaches a turn handed out now, judged on
 * what the session and the turn say of its place. A session with no agent
 * or workspace has no folder.
 */
export async function memoryAccessAtHandOut(
  tx: Database,
  input: {
    session: typeof sessions.$inferSelect;
    turn: typeof turns.$inferSelect;
  },
  participation: Pick<SessionPlaceParticipation, "place">,
): Promise<MemoryAccess> {
  const { session, turn } = input;
  if (session.workspaceId === null || session.agentReleaseId === null) {
    return "off";
  }
  const [row] = rowsOf<{
    agent_id: string | null;
    agent_access: MemoryAccess | null;
    ceiling: MemoryAccess;
    scope: string | null;
    turn_origin: MemoryTurnPlace["turnOrigin"];
    earlier_below: boolean;
  }>(
    await tx.execute(sql`
      SELECT handed.agent_id,
        ${memoryLevelsOf(sql`handed.agent_id`, session.workspaceId)},
        (SELECT sh.scope FROM session_shares sh
          WHERE sh.session_id = ${session.id}) AS scope,
        ${turnOriginOf(sql`${session.id}`, sql`${turn.sequence}`)} AS turn_origin,
        EXISTS (SELECT 1 FROM turns e
          WHERE e.session_id = ${session.id} AND e.id <> ${turn.id}
            AND e.started_at IS NOT NULL
            AND e.memory_access IS DISTINCT FROM 'read_write') AS earlier_below
      FROM (SELECT ${agentIdOfRelease(session.agentReleaseId)} AS agent_id) handed`),
  );
  if (!row || row.agent_id === null || row.agent_access === null) return "off";
  const scope = row.scope ?? "workspace";
  return turnMemoryAccess({
    agentAccess: row.agent_access,
    ceiling: row.ceiling,
    scope: SCOPES.includes(scope) ? (scope as SessionShareScope) : "unknown",
    requesterKind:
      requesterKindSchema.safeParse(turn.requesterKind).data ?? "unknown",
    slackUserKind: requesterSlackKindOf(turn.requesterAuth),
    slackPlace: await participation.place(tx, {
      sessionId: session.id,
      agentId: row.agent_id,
      parentConversationId: session.parentConversationId,
    }),
    turnOrigin: row.turn_origin,
    preview: session.preview,
    conversation: false,
    earlierBelowReadWrite: row.earlier_below,
  });
}
